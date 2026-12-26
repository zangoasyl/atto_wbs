# frozen_string_literal: true

module AttoWbs
  # Liest und schreibt die gemeinsame Anordnung der Karte. Die Anordnung
  # gehört zum Knoten: Sie sieht in jeder Karte gleich aus, in der der Knoten
  # unter demselben Elternknoten hängt.
  #
  # Ein Eintrag: { parent: 'i3', pos: [along, dy] | nil, side: 'L' | 'R' | nil,
  # rank: Integer | nil }, dazu – nur wenn gesetzt – color: Name der Astfarbe
  # und icons: [Namen der Symbole]. Gelesen und geschrieben wird nur für
  # Knoten, die für die Person in der Karte liegen.
  #
  # Geschrieben wird je Feld: Der Browser schickt nur, was die Person
  # geändert hat. Felder, die im Eintrag fehlen, bleiben, wie sie gespeichert
  # sind – so überschreibt, wer Geschwister umsortiert, nicht die Position,
  # die jemand anderes inzwischen gespeichert hat. Das gilt, solange der
  # Elternknoten derselbe ist; für einen anderen Elternknoten beginnt der
  # Eintrag leer.
  #
  # Astfarbe und Symbole hängen nicht am Elternknoten: Sie gehören zum Knoten
  # selbst, bleiben beim Umhängen stehen und gelten auch für die Mitte der
  # Karte. Position, Seite und Rang gibt es für die Mitte nicht.
  class LayoutStore
    # Weiter liegt kein frei platzierter Knoten von seinem Elternknoten weg;
    # dieselbe Grenze hält der Browser ein (MAX_OFFSET in model/position.js).
    MAX_OFFSET = 5_000
    MAX_RANK = 1_000_000
    # Die Astfarben und Symbole, die es gibt (dieselben Namen wie im Browser,
    # model/decor.js); höchstens MAX_ICONS Symbole je Knoten.
    COLORS = %w[red orange yellow green teal blue violet pink grey].freeze
    ICONS = %w[flag star question attention check clock idea risk lock pin].freeze
    MAX_ICONS = 3
    BLANK = { along: nil, dy: nil, side: nil, rank: nil }.freeze
    KEY = /\A([ip])([1-9]\d{0,9})\z/

    def initialize(scope, user = User.current)
      @scope = scope
      @user = user
    end

    # Einträge der Karte als { Schlüssel => Eintrag }. issue_ids sind die
    # geladenen Tickets der Karte. Position, Seite und Rang werden nur
    # ausgeliefert, wenn auch der Elternknoten zur Karte gehört; sonst gälten
    # sie hier ohnehin nicht und verrieten nur eine Ticketnummer. Farbe und
    # Symbole kommen immer mit – dann ohne Elternknoten.
    def read(issue_ids)
      known = known_keys(issue_ids)
      root = "p#{@scope.root.id}"
      rows = AttoWbsNode.where(kind: 'issue', ref_id: issue_ids)
                        .or(AttoWbsNode.where(kind: 'project', ref_id: @scope.project_ids))
      rows.each_with_object({}) do |row, nodes|
        placed = row.key != root && known.include?(row.parent_key)
        decor = decor_of(row)
        next unless placed || decor.any?

        nodes[row.key] = (placed ? entry(row) : { parent: nil, pos: nil, side: nil, rank: nil }).merge(decor)
      end
    end

    # Schreibt { Schlüssel => Eintrag | nil }. Vom Eintrag zählen die Felder,
    # die er nennt (pos, side, rank, color, icons); nil löscht Position, Seite
    # und Rang. Eine Zeile ohne jeden Wert wird gelöscht. Was nicht passt,
    # wird je Knoten abgelehnt; der Rest wird gespeichert.
    # Liefert { saved: Anzahl, rejected: { Schlüssel => Grund } }.
    #
    # write speichert die Knoten für sich allein. Kommen Rahmen mit, speichert LayoutSave beides
    # zusammen in einer Transaktion – aus denselben Schritten (put, sweep).
    def write(nodes)
      result = nil
      # Speichern zwei Personen denselben neuen Knoten im selben Augenblick, stößt die zweite an den
      # eindeutigen Index; beim nächsten Anlauf findet sie die Zeile der ersten und führt ihre Felder
      # mit ihr zusammen. Ebenso, wenn die Datenbank dieses Speichern als Opfer eines Deadlocks
      # zurücknimmt (siehe Retry).
      Retry.run { LayoutSave.transaction { result = put(nodes) } }
      sweep
      result
    end

    # Ein Anlauf des Speicherns, in der Transaktion des Aufrufers (LayoutSave.transaction). Ergebnis wie von
    # write. Welche Knoten für die Person in der Karte liegen, wird unmittelbar vor dem Schreiben nachgesehen –
    # ohne Sperre auf den Tickets (siehe FrameStore#put).
    def put(nodes)
      accepted, rejected = sort_out(nodes)
      store(accepted)
      { saved: accepted.size, rejected: rejected }
    end

    # Zeilen gelöschter Tickets und Projekte wegräumen. Aufräumen ist Kür und
    # läuft, nachdem das Speichern festgeschrieben ist. Es hält die Antwort
    # nicht auf: Was ein anderer gerade sperrt, bleibt liegen (siehe Orphans).
    # Scheitert es an der Datenbank, wird daraus kein Fehler der Anfrage. Was
    # liegen bleibt, räumt das nächste Speichern weg – auch, was über die
    # Obergrenze einer Anfrage hinausgeht (budget, siehe Orphans).
    def sweep(budget = Orphans::Budget.new)
      Orphans.delete(Orphans.without(AttoWbsNode.where(kind: 'issue'), :ref_id, Issue), budget: budget)
      Orphans.delete(Orphans.without(AttoWbsNode.where(kind: 'project'), :ref_id, Project), budget: budget)
      nil
    rescue ActiveRecord::StatementInvalid => e
      Rails.logger.warn("attoWBS: Aufräumen der Anordnung abgebrochen: #{e.class}: #{e.message}")
      nil
    end

    private

    def entry(row)
      { parent: row.parent_key,
        pos: row.along && row.dy ? [number(row.along), number(row.dy)] : nil,
        side: row.side, rank: row.rank }
    end

    # Farbe und Symbole einer Zeile, nur soweit gesetzt.
    def decor_of(row)
      decor = {}
      decor[:color] = row.color if row.color.present?
      decor[:icons] = row.icons.split(',') if row.icons.present?
      decor
    end

    # Ganze Zahlen ohne Nachkommastelle ausliefern.
    def number(value)
      value == value.to_i ? value.to_i : value
    end

    def inner_project_ids
      @scope.project_ids - [@scope.root.id]
    end

    def known_keys(issue_ids)
      issue_ids.to_set { |id| "i#{id}" }.merge(@scope.project_ids.map { |id| "p#{id}" })
    end

    # Trennt in [{ [kind, id] => Werte | :unplace }, { Schlüssel => Grund }].
    def sort_out(nodes)
      parsed = nodes.to_h { |key, _| [key, KEY.match(key.to_s)] }
      wanted = parsed.values.compact.select { |match| match[1] == 'i' }.map { |match| match[2].to_i }
      issues = @scope.issues.where(id: wanted).pluck(:id).to_set
      projects = inner_project_ids.to_set

      accepted = {}
      rejected = {}
      nodes.each do |key, value|
        match = parsed[key]
        id = match && match[2].to_i
        values = value.nil? ? :unplace : attributes(value)
        if match.nil? || !in_map?(match[1], id, values, issues, projects)
          rejected[key.to_s] = 'unknown'
        elsif values
          accepted[[AttoWbsNode::KINDS[match[1]], id]] = values
        else
          rejected[key.to_s] = 'invalid'
        end
      end
      [accepted, rejected]
    end

    # Liegt der Knoten für diesen Eintrag in der Karte? Die Mitte der Karte
    # gehört nur für Farbe und Symbole dazu – einen Platz hat sie nicht.
    def in_map?(letter, id, values, issues, projects)
      return issues.include?(id) if letter == 'i'
      return true if projects.include?(id)

      # values nil: ein unbrauchbarer Eintrag – der ist 'invalid', nicht 'unknown'.
      id == @scope.root.id && (values.nil? || (values.is_a?(Hash) && values[:columns].empty?))
    end

    # Die genannten Felder eines Eintrags als { parent_key:, columns:, decor: }
    # oder nil, wenn er nicht passt. Nennt er kein Feld, ändert er nichts.
    def attributes(value)
      return nil unless value.is_a?(Hash)

      columns = layout_columns(value)
      decor = decor_columns(value)
      return nil unless columns && decor
      return { columns: {}, decor: decor } if columns.empty?
      return nil unless value['parent'].is_a?(String) && KEY.match?(value['parent'])

      { parent_key: value['parent'], columns: columns, decor: decor }
    end

    # Position, Seite und Rang, soweit genannt; nil, wenn ein Wert nicht passt.
    def layout_columns(value)
      columns = {}
      if value.key?('pos')
        pos = value['pos']
        return nil unless pos.nil? || (pos.is_a?(Array) && pos.size == 2 && pos.all? { |n| offset?(n) })

        columns[:along] = pos&.first
        columns[:dy] = pos&.last
      end
      if value.key?('side')
        return nil unless value['side'].nil? || %w[L R].include?(value['side'])

        columns[:side] = value['side']
      end
      if value.key?('rank')
        rank = value['rank']
        return nil unless rank.nil? || (rank.is_a?(Integer) && rank.between?(0, MAX_RANK))

        columns[:rank] = rank
      end
      columns
    end

    # Farbe und Symbole, soweit genannt; nil, wenn ein Wert nicht passt.
    def decor_columns(value)
      decor = {}
      if value.key?('color')
        return nil unless value['color'].nil? || COLORS.include?(value['color'])

        decor[:color] = value['color']
      end
      if value.key?('icons')
        icons = value['icons'] || []
        return nil unless icons.is_a?(Array) && icons.size <= MAX_ICONS && icons.uniq.size == icons.size
        return nil unless icons.all? { |icon| ICONS.include?(icon) }

        decor[:icons] = icons.empty? ? nil : icons.join(',')
      end
      decor
    end

    def offset?(number)
      (number.is_a?(Integer) || (number.is_a?(Float) && number.finite?)) && number.abs <= MAX_OFFSET
    end

    # Schreibt die angenommenen Einträge – in der Transaktion des Aufrufers.
    def store(accepted)
      return if accepted.empty?

      existing = rows_for(accepted.keys).index_by { |row| [row.kind, row.ref_id] }
      # Neue Zeilen entstehen immer in derselben Reihenfolge: Legen zwei dieselben Knoten zugleich an, wartet der
      # eine am eindeutigen Index auf den anderen, statt dass sie sich über Kreuz verklemmen.
      accepted.sort_by(&:first).each do |(kind, id), values|
        row = existing[[kind, id]]
        if values == :unplace
          unplace(row) if row
        elsif values[:columns].any? || values[:decor].any?
          merge(row || AttoWbsNode.new(kind: kind, ref_id: id, parent_key: ''), values)
        end
      end
    end

    # Nimmt Position, Seite und Rang weg; Farbe und Symbole bleiben.
    def unplace(row)
      row.assign_attributes(BLANK)
      keep(row)
    end

    # Setzt die genannten Felder. Gilt die Zeile für einen anderen
    # Elternknoten, zählt von ihrer alten Position, Seite und ihrem Rang
    # nichts mehr; Farbe und Symbole bleiben.
    def merge(row, values)
      if values[:columns].any?
        unless row.parent_key == values[:parent_key]
          row.assign_attributes(BLANK)
          row.parent_key = values[:parent_key]
        end
        row.assign_attributes(values[:columns])
      end
      row.assign_attributes(values[:decor])
      keep(row)
    end

    # Speichert die Zeile, wenn sie noch etwas trägt; sonst verschwindet sie.
    def keep(row)
      placed = !(row.along.nil? && row.side.nil? && row.rank.nil?)
      row.parent_key = '' unless placed
      if !placed && row.color.blank? && row.icons.blank?
        row.delete if row.persisted?
      elsif row.changed?
        row.assign_attributes(updated_by_id: @user.id, updated_on: Time.current)
        row.save!
      end
    end

    # Die Zeilen dieser Knoten, gesperrt: Zwischen dem Lesen und dem Schreiben ändert sie niemand. Sonst geriete
    # etwa ein Rang unter dem alten Elternknoten in die Zeile, die jemand gerade umgehängt hat. Nach Nummer
    # geordnet, damit sich zwei nicht über Kreuz verklemmen.
    def rows_for(pairs)
      by_kind = pairs.group_by(&:first).transform_values { |list| list.map(&:last) }
      AttoWbsNode.where(kind: 'issue', ref_id: by_kind['issue'] || [])
                 .or(AttoWbsNode.where(kind: 'project', ref_id: by_kind['project'] || []))
                 .order(:id).lock
    end
  end
end
