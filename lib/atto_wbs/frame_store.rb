# frozen_string_literal: true

module AttoWbs
  # Liest und schreibt die Rahmen der Karte: beschriftete, farbige Rahmen um
  # einen Ast ('branch': ein Knoten samt allem darunter) oder um eine feste
  # Auswahl von Knoten ('nodes'). Ein Rahmen gehört zu seinen Knoten und
  # erscheint in jeder Karte, in der mindestens einer davon liegt.
  #
  # Gelesen und geschrieben wird nur, was für die Person in der Karte liegt:
  # Mitglieder, die sie nicht sieht, werden weder ausgeliefert noch beim
  # Löschen durch sie entfernt. Ändern nimmt nie ein Mitglied heraus: Der
  # Browser kennt nur die Mitglieder, die seine Karte geladen hat – über der
  # Ladegrenze fehlen ihm erledigte oder abgeschnittene Tickets –, und was er
  # nicht nennt, ist deshalb nicht abgewählt. Ein Mitglied verlässt seinen
  # Rahmen mit dem Rahmen oder mit dem Ticket.
  class FrameStore
    KINDS = %w[branch nodes].freeze
    MAX_LABEL = 60
    # Mehr Rahmen nimmt eine Anfrage nicht an.
    MAX_FRAMES = 200
    # Mehr Knoten fasst ein Rahmen nicht: Ein neuer Rahmen um mehr Knoten und eine Änderung, mit der es
    # mehr würden, werden mit dem Grund „full“ abgelehnt. Wer an einem Rahmen nichts dazunimmt, darf ihn
    # weiter beschriften, färben und löschen – auch an der Grenze und, in alten Daten, darüber.
    MAX_MEMBERS = 500
    # So viele Mitglieder nennen die Rahmen, die eine Anfrage speichert, zusammen höchstens; ein Rahmen,
    # mit dem es mehr würden, wird abgelehnt. Was ohnehin nicht gespeichert wird, zählt nicht mit.
    MAX_REQUEST_MEMBERS = 5_000
    NEW_KEY = /\Ax[1-9]\d{0,8}\z/
    OLD_KEY = /\Af([1-9]\d{0,9})\z/
    # Ein gespeichertes Mitglied eines Rahmens (Zeile von AttoWbsFrameNode).
    Member = Struct.new(:id, :kind, :ref_id)
    private_constant :Member

    def initialize(scope, user = User.current)
      @scope = scope
      @user = user
    end

    # Rahmen der Karte als [{ id:, label:, color:, kind:, nodes: [Schlüssel], by:, at: }],
    # in der Reihenfolge ihres Anlegens. issue_ids sind die geladenen Tickets.
    # by und at nennen, wer den Rahmen zuletzt gespeichert hat (Nummer der Person oder nil) und wann
    # (UTC auf Sekunden, wie now in den Kartendaten): Daran erkennt der Browser nach einem Speichern mit
    # offenem Ausgang, ob ein Rahmen der eigene ist und ob ihn seither jemand geändert hat.
    # Redmine speichert Zeiten in der Ortszeit des Servers: In der doppelten Stunde am Ende der Sommerzeit
    # ist die gespeicherte Zeit zweideutig, und at kann um eine Stunde danebenliegen (nicht bei UTC).
    def read(issue_ids)
      mine = AttoWbsFrameNode.where(kind: 'issue', ref_id: issue_ids)
                             .or(AttoWbsFrameNode.where(kind: 'project', ref_id: @scope.project_ids))
                             .order(:id).to_a
      frames = AttoWbsFrame.where(id: mine.map(&:frame_id).uniq).index_by(&:id)
      mine.group_by(&:frame_id).sort_by(&:first).filter_map do |frame_id, members|
        frame = frames[frame_id]
        next unless frame

        { id: frame.id, label: frame.label, color: frame.color, kind: frame.kind, nodes: members.map(&:key),
          by: frame.updated_by_id, at: frame.updated_on.utc.iso8601 }
      end
    end

    # Schreibt { 'x<n>' => Rahmen (neu), 'f<id>' => Rahmen | nil (ändern | löschen) }.
    # Ändern setzt Beschriftung und Farbe und nimmt genannte Knoten dazu.
    # Was nicht passt, wird je Rahmen abgelehnt; der Rest wird gespeichert.
    # Genannte Knoten, die es nicht mehr gibt oder die die Person nicht sieht,
    # bleiben weg; ein Rahmen ohne einen einzigen Knoten der Karte wird abgelehnt.
    # Liefert { saved:, rejected: { Schlüssel => Grund }, created: { 'x1' => 'f17' } }.
    # Gründe: 'invalid' (Angaben unbrauchbar oder zu viel für eine Anfrage), 'unknown' (den Rahmen oder
    # seine Knoten gibt es für die Person nicht), 'full' (mehr Knoten, als ein Rahmen fasst).
    #
    # write speichert die Rahmen für sich allein. Der Controller speichert sie zusammen mit den Knoten
    # der Anordnung in einer Transaktion (LayoutSave) – aus denselben Schritten (put, sweep).
    def write(frames)
      result = nil
      # Nimmt jemand zugleich dasselbe Mitglied in denselben Rahmen, stößt die zweite Zeile an den
      # eindeutigen Index: noch einmal von vorn, dann steht das Mitglied schon da. Ebenso, wenn die
      # Datenbank dieses Speichern als Opfer eines Deadlocks zurücknimmt (siehe Retry).
      Retry.run { LayoutSave.transaction { result = put(frames) } }
      sweep
      result
    end

    # Ein Anlauf des Speicherns, in der Transaktion des Aufrufers (LayoutSave.transaction). Ergebnis wie von write.
    #
    # Erst werden die Rahmen der Anfrage samt ihren Mitgliedern gesperrt (hold), dann wird nachgesehen, welche
    # Knoten in der Karte liegen, dann geschrieben. In dieser Reihenfolge, weil das Sperren warten kann, bis ein
    # anderer mit einem der Rahmen fertig ist: Was davor nachgesehen wäre, könnte danach nicht mehr stimmen – ein
    # Ticket, das inzwischen aus der Karte verschoben ist, käme trotzdem in den Rahmen. Die Tickets selbst werden
    # nicht gesperrt: Sie gehören Redmine, und wer eines speichert, soll nicht auf die Karte warten. Verlässt ein
    # Ticket die Karte zwischen Nachsehen und Festschreiben, ist das Ergebnis dasselbe, als verließe es sie gleich
    # danach: Es bleibt Mitglied seines Rahmens (ist es gelöscht, räumt sweep es weg).
    def put(frames)
      result = { saved: 0, rejected: {}, created: {} }
      wanted = requested(frames)
      return result if wanted.empty?

      held = hold(wanted)
      fitting, visible = looked_up(wanted, held)
      @budget = MAX_REQUEST_MEMBERS
      fitting.each { |key, value| apply(key, value, held, visible, result) }
      result
    end

    # Mitglieder gelöschter Tickets und Projekte wegräumen, ebenso Zeilen ohne Rahmen und Rahmen ohne Mitglied.
    # Aufräumen ist Kür und läuft, nachdem das Speichern festgeschrieben ist. Es hält die Antwort nicht
    # auf: Was ein anderer gerade sperrt, bleibt liegen (siehe Orphans). Scheitert es an der Datenbank,
    # wird daraus kein Fehler der Anfrage. Was liegen bleibt, räumt das nächste Speichern weg – auch, was
    # über die Obergrenze einer Anfrage hinausgeht (budget, siehe Orphans).
    def sweep(budget = Orphans::Budget.new)
      Orphans.delete(Orphans.without(AttoWbsFrameNode.where(kind: 'issue'), :ref_id, Issue), budget: budget)
      Orphans.delete(Orphans.without(AttoWbsFrameNode.where(kind: 'project'), :ref_id, Project), budget: budget)
      Orphans.delete(Orphans.without(AttoWbsFrameNode.all, :frame_id, AttoWbsFrame), budget: budget)
      Orphans.delete(Orphans.without(AttoWbsFrame.all, :id, AttoWbsFrameNode, :frame_id), budget: budget)
      nil
    rescue ActiveRecord::StatementInvalid => e
      Rails.logger.warn("attoWBS: Aufräumen der Rahmen abgebrochen: #{e.class}: #{e.message}")
      nil
    end

    private

    # Was die Anfrage je Rahmen will, als { Schlüssel => :remove (löschen) | geprüfte Angaben | :full | nil }.
    # nil heißt: Schlüssel oder Angaben passen der Form nach nicht; :full: ein neuer Rahmen um mehr Knoten,
    # als ein Rahmen fasst. Beides steht fest, bevor die Datenbank gefragt wird – nach den Knoten eines
    # solchen Rahmens wird gar nicht erst gesucht.
    def requested(frames)
      frames.to_h do |key, value|
        key = key.to_s
        fresh = NEW_KEY.match?(key)
        next [key, nil] unless fresh || OLD_KEY.match?(key)

        [key, value.nil? ? :remove : attributes(value, fresh)]
      end
    end

    # Sperrt die bestehenden Rahmen der Anfrage und ihre Mitglieder: { Nummer => [Rahmen, [Mitglied, …]] }.
    # Zuerst die Zeilen der Rahmen, alle auf einmal und nach Nummer geordnet: Wer einen davon zugleich ändert oder
    # löscht, wartet (oder ist schon fertig – dann gilt sein Stand), zwei verklemmen sich dabei nicht über Kreuz,
    # und das Aufräumen eines anderen lässt den Rahmen solange liegen (Orphans), auch wenn er in diesem Augenblick
    # kein Mitglied hat. Auch die Mitglieder werden gesperrt: Sonst räumte sie das Aufräumen eines anderen weg,
    # während hier mit ihnen gerechnet wird.
    def hold(wanted)
      ids = wanted.keys.filter_map { |key| frame_id(key) }
      return {} if ids.empty?

      frames = AttoWbsFrame.where(id: ids).order(:id).lock.to_a
      members = AttoWbsFrameNode.where(frame_id: frames.map(&:id)).order(:id).lock
                                .pluck(:frame_id, :id, :kind, :ref_id).group_by(&:first)
      frames.to_h { |frame| [frame.id, [frame, (members[frame.id] || []).map { |row| Member.new(*row.drop(1)) }]] }
    end

    # Welche Knoten der Anfrage in der Karte liegen (ohne Sperre): liefert [Anfrage, sichtbare Knoten]. In der
    # Anfrage steht danach :full für jede Änderung, die mehr neue Knoten nennt, als ein Rahmen fasst – sie kann
    # nicht gelingen, und nach ihren Knoten wird nicht gesucht. So bleibt die Abfrage nach sichtbaren Tickets
    # begrenzt (je Rahmen seine Mitglieder und höchstens MAX_MEMBERS neue), obwohl ein bestehender Rahmen mehr
    # als MAX_MEMBERS Knoten nennen darf.
    def looked_up(wanted, held)
      stored = held.transform_values { |_, members| members.map { |member| [member.kind, member.ref_id] } }
      asked = stored.values.flatten(1)
      fitting = wanted.to_h do |key, value|
        fresh = value.is_a?(Hash) ? value[:nodes] - (stored[frame_id(key)] || []) : []
        next [key, :full] if fresh.size > MAX_MEMBERS

        asked.concat(fresh)
        [key, value]
      end
      [fitting, visible_among(asked)]
    end

    # Die Nummer des bestehenden Rahmens zu diesem Schlüssel, sonst nil.
    def frame_id(key)
      OLD_KEY.match(key)&.[](1)&.to_i
    end

    # Die Grenze für die Mitglieder einer Anfrage (MAX_REQUEST_MEMBERS): Nimmt die Mitglieder, die ein
    # Rahmen nennt, davon weg – oder liefert false, wenn sie nicht mehr hineinpassen. Gefragt wird erst,
    # wenn sonst nichts gegen den Rahmen spricht und er gespeichert würde. So verbraucht nichts, wer
    # aus einem anderen Grund abgelehnt wird oder selbst nicht mehr hineinpasst; was nach ihm kommt
    # und noch Platz findet, bleibt. Eine Löschung nennt keine Mitglieder und fragt nicht.
    def afford?(members)
      return false if members > @budget

      @budget -= members
      true
    end

    def apply(key, wanted, held, visible, result)
      outcome = if NEW_KEY.match?(key)
                  create(key, wanted, visible, result)
                elsif (id = frame_id(key))
                  change(held[id], wanted, visible)
                else
                  'invalid'
                end
      if outcome == :ok
        result[:saved] += 1
      else
        result[:rejected][key] = outcome
      end
    end

    def create(key, wanted, visible, result)
      return 'full' if wanted == :full
      return 'invalid' unless wanted.is_a?(Hash)

      nodes = wanted[:nodes].select { |node| visible.include?(node) }
      return 'unknown' if nodes.empty?
      return 'invalid' unless afford?(wanted[:nodes].size)

      frame = AttoWbsFrame.create!(label: wanted[:label], color: wanted[:color], kind: wanted[:kind], **saved_now)
      nodes.each { |kind, id| AttoWbsFrameNode.create!(frame_id: frame.id, kind: kind, ref_id: id) }
      result[:created][key] = "f#{frame.id}"
      :ok
    end

    # Ändert oder löscht einen gesperrten Rahmen (held: [Rahmen, Mitglieder] oder nil, siehe hold). Für die
    # Person gibt es ihn nur, wenn sie mindestens eines seiner Mitglieder in dieser Karte sieht.
    def change(held, wanted, visible)
      frame, members = held || [nil, []]
      seen, hidden = members.partition { |member| visible.include?([member.kind, member.ref_id]) }
      return 'unknown' if seen.empty?
      return remove(frame, seen, hidden) if wanted == :remove
      return 'full' if wanted == :full
      return 'invalid' unless wanted && wanted[:kind] == frame.kind

      have = members.map { |member| [member.kind, member.ref_id] }
      # Ein Ast-Rahmen gehört zu genau einem Knoten, und der bleibt derselbe.
      return 'invalid' if frame.kind == 'branch' && wanted[:nodes] != have

      added = (wanted[:nodes] - have).select { |node| visible.include?(node) }
      # Kein Rahmen wächst über die Grenze. Gezählt wird, was in ihm steht – auch Mitglieder, die die
      # Person nicht sieht – und was dazukäme. Wer nichts dazunimmt, ändert nur Beschriftung und Farbe:
      # Das geht auch an der Grenze und bei einem Rahmen, der in alten Daten schon darüber liegt.
      return 'full' if added.any? && have.size + added.size > MAX_MEMBERS
      return 'invalid' unless afford?(wanted[:nodes].size)

      update(frame, added, wanted)
      :ok
    end

    # Nimmt heraus, was die Person sieht. Bleibt etwas, das sie nicht sieht, bleibt der Rahmen damit
    # stehen – mit anderen Mitgliedern als zuvor, also von ihr zuletzt gespeichert.
    def remove(frame, seen, hidden)
      AttoWbsFrameNode.where(id: seen.map(&:id)).delete_all
      hidden.empty? ? frame.delete : frame.update!(saved_now)
      :ok
    end

    def update(frame, added, wanted)
      added.each { |kind, id| AttoWbsFrameNode.create!(frame_id: frame.id, kind: kind, ref_id: id) }
      frame.update!(label: wanted[:label], color: wanted[:color], **saved_now)
    end

    # Wer den Rahmen zuletzt gespeichert hat und wann: gesetzt beim Anlegen und bei jeder Änderung an
    # Beschriftung, Farbe oder Mitgliedern (ausgeliefert als by und at, siehe read).
    def saved_now
      { updated_by_id: @user.id, updated_on: Time.current }
    end

    # { label:, color:, kind:, nodes: [[kind, id], …] } oder nil, wenn der Rahmen nicht passt. Jeder
    # Knoten steht einmal darin, auch wenn die Anfrage ihn mehrfach nennt.
    # fresh: ein neuer Rahmen. Nennt er mehr Knoten, als ein Rahmen fasst, kommt :full. Ein bestehender
    # darf mehr nennen: Der Browser nennt beim Ändern alle Mitglieder, die er kennt, und in alten Daten
    # können das mehr sein. Mehr als eine ganze Anfrage speichern dürfte, nennt auch er nicht.
    def attributes(value, fresh)
      return nil unless value.is_a?(Hash)

      label = value['label']
      nodes = value['nodes']
      return nil unless label.is_a?(String) && LayoutStore::COLORS.include?(value['color']) && KINDS.include?(value['kind'])
      return nil unless nodes.is_a?(Array) && nodes.any?
      # Ein Ast-Rahmen hat genau einen Knoten: Für ihn ist „zu viele“ kein voller Rahmen, sondern unbrauchbar.
      return (value['kind'] == 'branch' ? nil : :full) if fresh && nodes.size > MAX_MEMBERS
      return nil if nodes.size > MAX_REQUEST_MEMBERS

      label = label.strip
      pairs = nodes.map { |key| pair(key) }
      # Ein NUL-Zeichen nimmt PostgreSQL in keinem Text an.
      return nil if label.length > MAX_LABEL || label.include?("\u0000") || pairs.include?(nil)

      pairs.uniq!
      return nil if value['kind'] == 'branch' && pairs.size != 1

      { label: label, color: value['color'], kind: value['kind'], nodes: pairs }
    end

    def pair(key)
      match = key.is_a?(String) && LayoutStore::KEY.match(key)
      match ? [AttoWbsNode::KINDS[match[1]], match[2].to_i] : nil
    end

    # Die Knoten der Karte, die die Person sieht, als Menge von [kind, id]: von den Tickets die unter
    # den genannten Knoten (nodes: [[kind, id], …]), dazu alle Projekte der Karte.
    def visible_among(nodes)
      ids = nodes.select { |kind, _| kind == 'issue' }.map(&:last).uniq
      issues = @scope.issues.where(id: ids).pluck(:id)
      issues.to_set { |id| ['issue', id] }.merge(@scope.project_ids.map { |id| ['project', id] })
    end
  end
end
