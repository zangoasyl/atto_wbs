# frozen_string_literal: true

require 'json'

module AttoWbs
  # Führt Buch über ein Speichern: eine Zeile (AttoWbsSave) unter der Kennung, die der Browser der Anfrage
  # gibt. Kommt die Antwort auf das Speichern nicht an, fragt die Karte unter dieser Kennung nach (settle) und
  # erfährt, was daraus wurde – statt es am Stand der Karte zu erraten.
  #
  # Die Zeile durchläuft:
  #   started  Das Speichern läuft – oder sein Prozess ist gestorben.
  #   done     Es ist fertig; answer ist, was der Browser als Antwort bekam (results und layout).
  #   aborted  Es endete mit einem unbekannten Fehler, oder das Nachsehen hat es für beendet erklärt: Ein Teil kann
  #            gespeichert sein, und mehr wird es nicht.
  #   void     Nachgesehen wurde, bevor es begann. Es wird nie ausgeführt.
  #
  # Wer eine Kennung bekommt, entscheidet allein der eindeutige Index: Das Speichern legt die Zeile als started an,
  # das Nachsehen als void. Genau einem gelingt es, der andere stößt an den Index – wartet dabei, bis der erste
  # festgeschrieben oder zurückgenommen hat – und richtet sich nach der Zeile, die dann dasteht. Darum gilt es
  # unter jeder Isolationsstufe, und ein Speichern, das noch in der Warteschlange des Servers steht, kann nach
  # einem „void“ nicht mehr zum Zug kommen. (Das Nachsehen liest vorher, ob es die Zeile schon gibt – sie
  # verschwindet nicht wieder. Das erspart ihm nur, auf PostgreSQL am Index auf eine laufende Änderung zu warten.)
  #
  # Der Index nennt Projekt und Kennung, nicht die Person: Hat sich im selben Browser inzwischen jemand anderes
  # angemeldet, ist die Kennung trotzdem vergeben. Sonst hieße es für ihn „nichts davon ist gespeichert“, und die
  # Karte sendete alles noch einmal. Die Antwort bekommt nur, wer gespeichert hat. Zufällig gleich sind zwei
  # Kennungen nicht (der Browser würfelt sie je Anfrage).
  #
  # „Läuft noch“, „fertig“ und „abgebrochen“ unterscheidet das Nachsehen bei einer Zeile started so:
  # 1. Hält jemand die Sperre des Speicherns (ApplyLock), läuft es noch. Genommen wird sie, bevor die Zeile
  #    entsteht. (Sie gilt je Person und Projekt: Läuft ein anderes Speichern derselben Person, heißt es bis zu
  #    dessen Ende „läuft noch“.)
  # 2. Hält sie niemand, erklärt das Nachsehen das Speichern für abgebrochen: aus started wird aborted – nur, wenn
  #    noch started dasteht. Ist es gerade fertig geworden, steht schon done da, denn die Antwort wird
  #    festgeschrieben, bevor die Sperre frei wird.
  # 3. Hält gerade jemand die Zeile selbst fest, läuft in diesem Augenblick eine Änderung: noch einmal „läuft noch“.
  # Hat das Speichern keine Sperre, nach der sich von hier aus fragen lässt (andere Datenbank, advisory_locks:
  # false, alle Plätze belegt, ein anderer Server des Datenbank-Verbunds, nicht angemeldet), entscheidet statt 1.
  # sein letztes Lebenszeichen (PATIENCE).
  #
  # „Abgebrochen“ stimmt, auch wenn es ein Irrtum war – die Verbindung zur Datenbank riss, Rails baute sie neu auf,
  # und das Speichern läuft ohne seine Sperre weiter: Es meldet sich zu Beginn JEDER Transaktion, in der es etwas
  # ändert (alive!), und hält dabei seine Zeile bis zu deren Ende fest. Steht dort nicht mehr started, ändert es
  # nichts mehr (GivenUp). Wer „abgebrochen“ hört, misst also an einem Stand, zu dem nichts mehr dazukommt. Die
  # eigene Zeile wird immer zuerst gesperrt, vor allen Tickets, und wer sie von außen anfasst, hält sonst nichts:
  # Verklemmen kann sich daran niemand.
  #
  # „Nichts davon ist gespeichert“ (void) sagt settle nur, wenn dieser Server davon wissen müsste. Lief die neue
  # Fassung eine Weile ohne die Tabelle, oder wurde sie weggenommen und neu angelegt, fehlen Zeilen zu früheren
  # Speichern. Darum steht in der Tabelle, seit wann es sie gibt (AttoWbsSave::MARKER, angelegt von der Migration),
  # und die Karte nennt beim Nachsehen, von welchem Stand aus sie gesendet hat (sent). Liegt das davor, heißt es
  # „unbekannt“; ungültig ist die Kennung auch dann.
  #
  # Nicht angemeldete Personen teilen sich eine Nummer, aber keine Kennung: Auch von ihnen sieht jede nur nach
  # ihrem eigenen Speichern. Eine Sperre gibt es für sie nicht.
  class SaveLog
    # Was als Kennung gilt.
    TOKEN = /\A[A-Za-z0-9-]{16,64}\z/
    # So lange nach seinem letzten Lebenszeichen gilt ein begonnenes Speichern ohne Sperre als laufend. Es meldet
    # sich vor jeder Änderung; während einer Änderung sagt schon die gesperrte Zeile, dass es läuft. Dazwischen
    # liegt nur, was Redmine nach dem Festschreiben tut (Mails einreihen). Zu kurz schadet nicht: Das Speichern
    # endet dann vorzeitig, und die Karte sendet den Rest.
    PATIENCE = 5.minutes
    # So lange bleibt eine Zeile mindestens stehen. Ist sie weg, sagte settle „nichts davon ist gespeichert“, auch
    # wenn es gespeichert ist. Der Browser glaubt das deshalb nur, wenn er vor höchstens 14 Tagen gesendet hat
    # (ein Entwurf mit offenem Ausgang kann beliebig alt sein); diese Frist muss deutlich länger sein.
    KEEP = 30.days
    # So viele alte Zeilen räumt ein Speichern höchstens weg.
    SWEEP = 1_000
    # Größere Antworten merkt sich das Speichern nicht; settle sagt dann „unbekannt“.
    MAX_ANSWER = 2.megabytes
    # So viel dürfen die Uhren der Server auseinandergehen.
    RESERVE = 1.hour
    # So alt darf der Stand sein, von dem aus gesendet wurde, damit der Browser ein „void“ glaubt.
    TRUST = 14.days

    # Unter dieser Kennung wird nicht (noch einmal) gespeichert: Nachgesehen wurde schon ('superseded'), oder ein
    # Speichern hat sie benutzt ('duplicate').
    class Taken < StandardError
      attr_reader :reason

      def initialize(reason)
        @reason = reason
        super
      end
    end

    # Dieses Speichern gilt als abgebrochen (oder seine Zeile ist verloren): Es darf nichts mehr ändern.
    class GivenUp < StandardError; end

    def self.token?(value)
      value.is_a?(String) && value.ascii_only? && TOKEN.match?(value)
    end

    # Räumt Zeilen weg, die älter als KEEP sind – damit gehen auch die gelöschter Projekte und Personen. Wartet auf
    # niemanden und löscht je Aufruf nur eine Portion (siehe Orphans). Scheitert es, wird daraus kein Fehler.
    def self.sweep
      old = AttoWbsSave.noted.where(begun_at: ...(Time.now.to_i - KEEP.to_i))
      Orphans.delete(old, budget: Orphans::Budget.new(SWEEP))
      nil
    rescue ActiveRecord::ActiveRecordError => e
      Rails.logger.warn("attoWBS: Aufräumen der Speichervorgänge abgebrochen: #{e.class}: #{e.message}")
      nil
    end

    def initialize(project, user, token)
      @project = project
      @user = user
      @token = token
    end

    # Führt den Block – das Speichern – aus, wenn die Kennung noch frei ist, merkt sich, was er liefert ({ results:,
    # layout: }), und gibt es zurück. Ist sie vergeben, läuft er nicht: Taken. Gerufen wird das, während die
    # Sperre gehalten wird; place sagt, wo sie liegt (ApplyLock.hold).
    #
    # Der Block bekommt etwas zum Rufen: am Anfang jeder Transaktion, in der er etwas ändert. Es wirft GivenUp, wenn
    # das Speichern inzwischen als abgebrochen gilt; dann muss er enden.
    #
    # Lässt sich der Beginn nicht festhalten, läuft der Block ebenfalls nicht, und der Fehler geht weiter: Ohne
    # Zeile sagte settle später „nichts davon ist gespeichert“. Nur wenn es die Tabelle nicht gibt (die Migration
    # steht noch aus), wird wie früher gespeichert – dann sagt auch settle nichts zu.
    # Lässt sich dagegen die Antwort nicht merken, bleibt das Speichern gelungen; settle kennt sie dann nicht.
    def once(place)
      id = begin_row(place)
      kept = false
      answer = yield(-> { alive!(id) })
      kept = remember(id, answer)
      answer
    ensure
      give_up(id) if id && !kept
    end

    # Was wurde aus dem Speichern? { state: 'busy' | 'void' | 'done' | 'unknown', answer: nur bei 'done' }.
    # Hat es noch nicht begonnen, wird es damit für immer ungültig; war es abgebrochen, ändert es nichts mehr.
    #
    # sent: now des Stands, von dem aus gesendet wurde (UTC, ISO 8601). Fehlt es, gilt der älteste Stand, bei dem
    # der Browser ein „void“ noch glaubt (TRUST): Gibt es die Tabelle länger, stimmt „void“ für ihn auf jeden Fall.
    def settle(sent = (Time.now - TRUST).utc.iso8601)
      row = find
      return never_begun(sent) if row.nil? && insert('void')

      row ||= find
      if row&.state == 'started'
        return { state: 'busy' } if running?(row)

        stop(row.id)
        row = find
      end
      outcome(row, sent)
    rescue ActiveRecord::StatementInvalid
      raise if table?

      not_known
    end

    # Wer unter dieser Kennung gespeichert hat: die Nummer der Person oder nil.
    def sender_id
      find&.user_id
    rescue ActiveRecord::StatementInvalid
      raise if table?

      nil
    end

    private

    def begin_row(place)
      row = insert('started', place)
      raise Taken, find&.state == 'void' ? 'superseded' : 'duplicate' unless row

      row.id
    rescue ActiveRecord::StatementInvalid => e
      raise if table?

      Rails.logger.warn("attoWBS: Speichern ohne Kennung, die Tabelle fehlt (redmine:plugins:migrate): #{e.message}")
      nil
    end

    # Legt die Zeile an: liefert sie – oder nil, wenn es für die Kennung schon eine gibt.
    def insert(state, place = nil)
      Retry.run do
        AttoWbsSave.transaction(requires_new: true) do
          now = Time.now.to_i
          AttoWbsSave.create!(project_id: @project.id, user_id: @user.id, token: @token, state: state, place: place,
                              begun_at: now, alive_at: now)
        end
      rescue ActiveRecord::RecordNotUnique
        nil
      end
    end

    # uncached: Rails merkt sich innerhalb einer Anfrage, was dieselbe Abfrage eben geliefert hat.
    def find
      AttoWbsSave.uncached { AttoWbsSave.find_by(project_id: @project.id, token: @token) }
    end

    # Die Zeile dieses Speicherns, solange es läuft. Die Nummer allein genügt nicht: Ging die Zeile bei einem Absturz der
    # Datenbank verloren, kann ihre Nummer inzwischen einem anderen Speichern gehören.
    def running(id)
      AttoWbsSave.where(id: id, project_id: @project.id, token: @token, state: 'started')
    end

    # Nimmt diese Zeile für den Rest der Transaktion, ohne auf jemanden zu warten: Ist sie nicht frei, liefert es nil.
    # Außerhalb einer Transaktion sagt es nur, ob sie gerade frei ist.
    # (Wo die Datenbank kein SKIP LOCKED kennt, wird gewartet.)
    def take(id)
      skip = AttoWbsSave.with_connection { |connection| Orphans.skip_locked?(connection) }
      running(id).lock(skip ? 'FOR UPDATE SKIP LOCKED' : true).pick(:id)
    end

    # Ein Lebenszeichen des laufenden Speicherns, in der Transaktion der nächsten Änderung: Hält die Zeile bis zu deren
    # Ende fest. id nil: Es gibt keine Zeile (die Tabelle fehlt).
    # Hält sie ein anderer, ist es das Nachsehen, das sie gerade für abgebrochen erklärt – oder die eigene alte Sitzung:
    # Das Netz riss, und die Datenbank hat es noch nicht bemerkt (das kann Stunden dauern). Beides beendet das Speichern.
    def alive!(id)
      return if id.nil? || (take(id) && running(id).update_all(alive_at: Time.now.to_i).positive?)

      Rails.logger.warn('attoWBS: Speichern vor seinem Ende beendet: Es galt inzwischen als abgebrochen.')
      raise GivenUp
    end

    # Erklärt ein begonnenes Speichern für abgebrochen. Wartet nicht: Hält jemand die Zeile fest, bleibt sie, wie sie
    # ist – dann läuft gerade eine Änderung. Wo gewartet werden muss (siehe take) und es der Datenbank zu lange dauert,
    # heißt es dasselbe.
    # Ohne Transaktion: Wird die Anfrage von außen beendet (Thread#kill), nähme Rails eine jetzt begonnene wieder zurück.
    # Beginnt genau zwischen den beiden Anweisungen die nächste Änderung, wird sie abgewartet; es ist dann die letzte.
    def stop(id)
      Retry.run { running(id).update_all(state: 'aborted') if take(id) }
    rescue ActiveRecord::LockWaitTimeout
      nil
    end

    def outcome(row, sent)
      case row&.state
      when 'void' then never_begun(sent)
      when 'started' then { state: 'busy' } # siehe stop
      when 'done' then row.user_id == @user.id ? done(row) : { state: 'unknown' }
      else { state: 'unknown' }
      end
    end

    def done(row)
      { state: 'done', answer: JSON.parse(row.answer) }
    rescue JSON::ParserError, TypeError => e
      Rails.logger.warn("attoWBS: Gemerkte Antwort nicht lesbar: #{e.class}: #{e.message.truncate(200)}")
      { state: 'unknown' }
    end

    # Es gibt keine Spur davon, dass dieses Speichern begonnen hat – und begonnen wird es jetzt nicht mehr.
    def never_begun(sent)
      witnessed?(sent) ? { state: 'void' } : not_known
    end

    # Hier fehlt das Wissen. Was sich noch sagen lässt, sagt die Sperre.
    def not_known
      { state: ApplyLock.held?(@project, @user) ? 'busy' : 'unknown' }
    end

    # Gab es die Tabelle schon, als von diesem Stand aus gesendet wurde? Unlesbares und Zeiten aus der Zukunft
    # belegen nichts, ebenso wenig eine Tabelle, die ihr Alter nicht (mehr) nennt.
    def witnessed?(sent)
      since = AttoWbsSave.since
      since && Time.iso8601(sent).to_i.between?(since + RESERVE.to_i, Time.now.to_i + RESERVE.to_i)
    rescue ArgumentError, TypeError
      false
    end

    # Arbeitet noch jemand an diesem Speichern? Wo sich nach seiner Sperre nicht fragen lässt, gilt es PATIENCE
    # lang nach seinem letzten Lebenszeichen als laufend. Ein Zeichen aus der Zukunft (die Uhren der Server gehen
    # auseinander) zählt nur ebenso lange.
    def running?(row)
      running = ApplyLock.running?(@project, row.user, row.place)
      running.nil? ? (Time.now.to_i - row.alive_at).abs < PATIENCE.to_i : running
    end

    # Merkt sich die Antwort. Liefert, ob es gelang; ein Fehler dabei ist keiner des Speicherns.
    # Nur ASCII, alles andere als \u…: So passt jedes Zeichen in jede Datenbank (utf8mb3; NUL auf PostgreSQL).
    def remember(id, answer)
      return true if id.nil?

      text = JSON.generate({ layout: nil }.merge(answer).as_json, ascii_only: true)
      raise ArgumentError, "zu groß (#{text.bytesize} Bytes)" if text.bytesize > MAX_ANSWER

      close(id, text)
      true
    rescue StandardError => e
      Rails.logger.warn("attoWBS: Antwort auf das Speichern nicht gemerkt: #{e.class}: #{e.message}")
      false
    end

    # Das Speichern endete ohne Antwort, oder sie ließ sich nicht merken. Hält die eigene alte Sitzung die Zeile noch
    # fest (siehe alive!), bleibt sie, wie sie ist: Das Nachsehen erklärt sie für abgebrochen, sobald sie frei ist.
    def give_up(id)
      stop(id)
    rescue ActiveRecord::ActiveRecordError => e
      Rails.logger.warn("attoWBS: Abgebrochenes Speichern nicht vermerkt: #{e.class}: #{e.message}")
    end

    # Beendet die Zeile mit ihrer Antwort – nur, wenn sie noch läuft: Was einmal feststeht, bleibt. Eine Antwort, deren
    # Festschreiben die Datenbank nicht mehr bestätigen konnte, wird so nicht überschrieben (auch von stop nicht), und
    # „abgebrochen“ wird nicht zu „fertig“.
    def close(id, answer)
      Retry.run { running(id).update_all(state: 'done', answer: answer) }
    end

    def table?
      AttoWbsSave.with_connection { |connection| connection.table_exists?(AttoWbsSave.table_name) }
    end
  end
end
