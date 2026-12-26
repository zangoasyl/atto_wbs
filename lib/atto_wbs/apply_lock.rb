# frozen_string_literal: true

require 'digest'

module AttoWbs
  # Hält fest, dass für eine Person in einem Projekt gerade ein apply läuft – damit die Karte, wenn sie
  # nach einem Speichern mit offenem Ausgang nachsieht (POST …/settle, in älteren Bündeln GET
  # …/data?settle=1), „der Server arbeitet noch“ erfährt, statt einen halb angewandten Stand zu lesen. apply
  # speichert Ticket für Ticket; es ist nicht eine einzige Transaktion. Was aus einem Speichern wurde, steht
  # in seiner Zeile (SaveLog); ob es noch läuft, sagt nur die Sperre.
  #
  # Festgehalten wird das mit einer Sperre der Datenbank-Sitzung (PostgreSQL: pg_try_advisory_lock_shared,
  # MySQL/MariaDB: GET_LOCK), nicht mit einer Zeile in einer Tabelle:
  # – Sie gilt über alle Prozesse des Servers hinweg, denn alle fragen dieselbe Datenbank.
  # – Sie endet mit ihrer Sitzung. Stirbt der Prozess mitten im apply, schließt sich seine Verbindung,
  #   und die Datenbank gibt die Sperre von selbst frei: Ein ewiges „arbeitet noch“ gibt es nicht.
  #   (Fällt der ganze Rechner aus oder reißt das Netz zur Datenbank, bemerkt sie das Ende der Sitzung
  #   erst nach ihren eigenen Fristen – TCP-Keepalive, wait_timeout. Wer nachsieht, begrenzt darum
  #   sein Warten.)
  # – Sie hat mit Transaktionen nichts zu tun: Sie übersteht jedes Festschreiben und Zurücknehmen in
  #   apply und sperrt keine Zeile.
  #
  # Als laufend gilt ein apply, sobald der Server ihn bearbeitet – nicht schon, während seine Anfrage noch
  # unterwegs ist oder in der Warteschlange des Servers steht. (Dort erklärt ihn das Nachsehen für ungültig,
  # wenn er eine Kennung trägt: siehe SaveLog.)
  #
  # Niemand wartet je auf eine solche Sperre. apply nimmt sie nur, wenn sie sofort zu haben ist, und
  # läuft sonst ohne sie; das Nachsehen fragt nur, ob sie jemand hält. Zwei apply derselben Person im
  # selben Projekt laufen nebeneinander, und „arbeitet noch“ gilt, bis beide fertig sind: Wer nachsieht,
  # kann nicht wissen, auf wessen Ergebnis er wartet.
  #
  # Die Sperre gehört der Sitzung, also der Verbindung. Darum hält hold die Verbindung der Anfrage für
  # seine Dauer fest (with_connection) und gibt die Sperre auf genau ihr wieder frei, bevor die
  # Verbindung zurück in den Vorrat geht. Steht nicht fest, ob das Freigeben gelungen ist, wird die
  # Verbindung weggeworfen – das beendet die Sitzung und mit ihr die Sperre.
  #
  # Keine Sperre gibt es
  # – auf anderen Datenbanken als PostgreSQL und MySQL/MariaDB,
  # – wenn database.yml „advisory_locks: false“ setzt. Das ist nötig, wo sich mehrere Anfragen eine
  #   Sitzung der Datenbank teilen (PgBouncer im Transaktionsmodus): Dort gehört eine Sperre der Sitzung
  #   nicht der Anfrage, die sie genommen hat.
  # – für nicht angemeldete Personen: Sie teilen sich eine Nummer, „dieselbe Person“ gibt es für sie nicht.
  # Hängt die Datenbank aus mehreren Servern zusammen, die jeder für sich Sperren führen (Galera), sieht
  # das Nachsehen nur die Sperren seines Servers. Darum merkt sich ein Speichern, wo seine Sperre liegt
  # (place), und running? sagt nur dann etwas, wenn es denselben Server fragt. Wo die Sperre nichts sagt,
  # hilft SaveLog sich mit dem letzten Lebenszeichen des Speicherns; data?settle=1 antwortet dort wie früher mit dem Stand.
  module ApplyLock
    # PostgreSQL: eine geteilte Sperre je Person und Projekt. Beliebig viele apply halten sie zugleich;
    # ob jemand sie hält, steht in pg_locks – gefragt wird, ohne selbst eine Sperre zu nehmen.
    class Shared
      def initialize(connection, text)
        @connection = connection
        # Der Schlüssel ist eine Zahl mit 64 Bit (mit Vorzeichen). pg_locks führt sie in zwei Hälften.
        @key = Digest::SHA256.digest(text).unpack1('q>')
      end

      # Alle, die speichern oder nachsehen, schreiben auf denselben Server: Einen anderen Ort gibt es nicht.
      def place
        'postgresql'
      end

      def acquire
        @connection.select_value("SELECT pg_try_advisory_lock_shared(#{@key})") == true
      end

      def release
        @connection.select_value("SELECT pg_advisory_unlock_shared(#{@key})") == true
      end

      def held?
        high = (@key >> 32) & 0xFFFFFFFF
        low = @key & 0xFFFFFFFF
        @connection.select_value(<<~SQL.squish).present?
          SELECT 1 FROM pg_locks
          WHERE locktype = 'advisory' AND granted AND objsubid = 1
            AND classid::bigint = #{high} AND objid::bigint = #{low}
            AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
          LIMIT 1
        SQL
      end
    end

    # MySQL/MariaDB: Dort schließen benannte Sperren einander aus. Eine Person hat deshalb je Projekt
    # SLOTS Plätze; jeder laufende apply belegt den ersten freien. Sind alle belegt, läuft ein weiterer
    # apply ohne Platz – „arbeitet noch“ gilt dann, solange einer der anderen läuft.
    class Named
      SLOTS = 4

      def initialize(connection, text)
        @connection = connection
        @text = text
        @name = nil
      end

      # Der Server, der die Sperren dieser Sitzung führt: In einem Verbund hat jeder seine eigenen.
      def place
        @place ||= @connection.select_value("SELECT CONCAT(@@hostname, ':', @@port)")
      end

      def acquire
        @name = names.find { |name| @connection.select_value("SELECT GET_LOCK(#{@connection.quote(name)}, 0)") == 1 }
        !@name.nil?
      end

      def release
        @connection.select_value("SELECT RELEASE_LOCK(#{@connection.quote(@name)})") == 1
      end

      def held?
        used = names.map { |name| "IS_USED_LOCK(#{@connection.quote(name)}) IS NOT NULL" }
        @connection.select_value("SELECT #{used.join(' OR ')}") == 1
      end

      private

      # Die Namen gelten für den ganzen Datenbank-Server – darum steht die Datenbank mit darin – und sind
      # höchstens 64 Zeichen lang.
      def names
        @names ||= begin
          base = Digest::SHA256.hexdigest("#{@connection.pool.db_config.database}/#{@text}")[0, 40]
          Array.new(SLOTS) { |slot| "atto_wbs:#{base}:#{slot}" }
        end
      end
    end

    # Führt den Block aus – einen apply dieser Person in diesem Projekt – und liefert, was er liefert.
    # Solange er läuft, meldet held? für dieselbe Person und dasselbe Projekt true, von jeder Verbindung
    # und jedem Prozess aus. Wie auch immer der Block endet: Danach ist die Sperre frei.
    # Der Block bekommt den Ort der Sperre (für running?) – oder nil, wenn es ohne sie geht.
    #
    # Das gilt auch, wenn der Server die Anfrage von außen abbricht (Thread#raise, Thread#kill, eine
    # Zeitgrenze): Rund um den Block – beim Nehmen und beim Freigeben – kommt ein solcher Abbruch nur an,
    # während auf die Datenbank gewartet wird (:on_blocking), nie zwischen zwei Anweisungen. Dort ist für
    # ihn gesorgt (take, give_back: Die Verbindung wird geschlossen, wenn offen ist, was die Sitzung
    # hält). Im Block gilt er sofort, wie überall sonst. Endet der apply auf anderem Weg genau zwischen
    # dem Nehmen und dem Merken der Sperre, weiß niemand von ihr: Dann wird die Verbindung geschlossen.
    #
    # Geschlossen wird sie auch, wenn der Block nicht zu Ende kam: Trifft ein Abbruch Rails, während es eine
    # Transaktion beginnt oder beendet, hält es sie für geschlossen, und die Datenbank führt sie weiter. Im Vorrat
    # hielte diese Verbindung ihre Zeilen fest (wer nach dem Speichern sieht, wartete auf PostgreSQL ohne Ende), und
    # was die nächste Anfrage auf ihr einzeln schreibt, wäre nie festgeschrieben. Das gilt auch, wo es keine Sperre
    # gibt. (Hatte der Aufrufer schon eine Transaktion offen, gehört die Verbindung ihm und bleibt.) Die Sperre geht
    # dann mit der Sitzung – einige Millisekunden später, so lange gilt der apply noch als laufend.
    def self.hold(project, user)
      ActiveRecord::Base.with_connection do |connection|
        Thread.handle_interrupt(Object => :on_blocking) do
          lock = nil
          stage = :taking
          borrowed = connection.transaction_open?
          begin
            lock = take(connection, project, user)
            stage = :running
            value = Thread.handle_interrupt(Object => :immediate) { yield(lock&.place) }
            stage = :done
            value
          ensure
            if stage == :done || (stage == :running && borrowed)
              give_back(connection, lock) if lock
            else
              discard(connection)
            end
          end
        end
      end
    end

    # Läuft für diese Person in diesem Projekt gerade ein apply?
    def self.held?(project, user)
      ActiveRecord::Base.with_connection do |connection|
        lock = lock_for(connection, project, user)
        # uncached: Die Antwort von eben gilt jetzt nicht mehr.
        lock ? connection.uncached { lock.held? } : false
      end
    rescue ActiveRecord::ActiveRecordError => e
      Rails.logger.warn("attoWBS: Ob noch gespeichert wird, ließ sich nicht feststellen: #{e.class}: #{e.message}")
      false
    end

    # Läuft ein apply dieser Person in diesem Projekt, dessen Sperre an diesem Ort liegt (place, siehe hold)?
    # true oder false – oder nil, wenn es sich von hier aus nicht sagen lässt: Er bekam keine Sperre, sie
    # liegt auf einem anderen Server, hier gibt es keine, oder die Datenbank antwortet nicht.
    def self.running?(project, user, place)
      return nil if place.nil? || user.nil?

      ActiveRecord::Base.with_connection do |connection|
        lock = lock_for(connection, project, user)
        connection.uncached { lock.held? if lock && lock.place == place }
      end
    rescue ActiveRecord::ActiveRecordError => e
      Rails.logger.warn("attoWBS: Ob das Speichern noch läuft, ließ sich nicht feststellen: #{e.class}: #{e.message}")
      nil
    end

    # Die Sperre für diese Person in diesem Projekt auf dieser Verbindung – oder nil, wo es keine gibt.
    def self.lock_for(connection, project, user)
      return nil unless user.logged?
      return nil if connection.respond_to?(:advisory_locks_enabled?) && !connection.advisory_locks_enabled?

      text = "atto_wbs/apply/#{project.id}/#{user.id}"
      case connection.adapter_name
      when /postg/i then Shared.new(connection, text)
      when /mysql|trilogy/i then Named.new(connection, text)
      end
    end

    # Nimmt die Sperre, wenn sie sofort zu haben ist: liefert sie dann, sonst nil. Scheitert das an der
    # Datenbank, läuft apply ohne sie – steht dabei nicht fest, ob die Sitzung sie doch hält, geht die
    # Verbindung nicht zurück in den Vorrat.
    def self.take(connection, project, user)
      lock = lock_for(connection, project, user)
      return nil unless lock

      settled = false
      taken = connection.uncached do
        lock.place # zuerst: Ist die Sperre genommen, fragt hold die Datenbank nicht mehr danach
        lock.acquire
      end
      settled = true
      taken ? lock : nil
    rescue ActiveRecord::ActiveRecordError => e
      Rails.logger.warn("attoWBS: Sperre für das laufende Speichern nicht bekommen: #{e.class}: #{e.message}")
      nil
    ensure
      discard(connection) if lock && !settled
    end

    def self.give_back(connection, lock)
      # Rails hat die Verbindung im Block selbst weggeworfen (eine Transaktion kam auf ihr nicht zu Ende,
      # etwa weil die Verbindung beim COMMIT riss): Ihre Sitzung ist zu Ende und die Sperre mit ihr. Jede
      # Anweisung baute die Verbindung nur neu auf – als Sitzung, die zu keinem Vorrat mehr gehört.
      return unless borrowed?(connection)

      settled = false
      freed = connection.uncached { lock.release }
      settled = true
      # Die Sitzung hielt die Sperre nicht mehr: Die Verbindung wurde zwischendurch neu aufgebaut (dann ist
      # die Sperre mit der alten Sitzung gegangen) – oder mehrere Anfragen teilen sich Sitzungen der
      # Datenbank, und die Sperre hängt an einer anderen (dann gehört advisory_locks: false gesetzt).
      Rails.logger.warn('attoWBS: Die Sperre für das laufende Speichern war beim Freigeben nicht mehr da.') unless freed
    rescue ActiveRecord::ActiveRecordError => e
      Rails.logger.warn("attoWBS: Sperre für das laufende Speichern nicht freigegeben: #{e.class}: #{e.message}")
    ensure
      discard(connection) unless settled
    end

    # Ist das noch die Verbindung, auf der die Sperre genommen wurde – verbunden und im Vorrat?
    def self.borrowed?(connection)
      connection.connected? && connection.pool.connections.include?(connection)
    end

    # Wirft die Verbindung weg, statt sie in den Vorrat zurückzugeben: Ihre Sitzung endet, und mit ihr
    # jede Sperre, die sie noch halten könnte.
    def self.discard(connection)
      connection.throw_away!
    rescue StandardError => e
      Rails.logger.warn("attoWBS: Verbindung nicht geschlossen: #{e.class}: #{e.message}")
    end

    private_class_method :take, :give_back, :borrowed?, :discard
  end
end
