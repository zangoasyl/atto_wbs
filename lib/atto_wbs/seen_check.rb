# frozen_string_literal: true

module AttoWbs
  # Hat ein Ticket noch den Stand, den die Person vor sich hatte, als sie es löschte – oder hat seither nur sie selbst
  # etwas daran geändert? Löschen lässt sich in Redmine nicht zurücknehmen: Im Zweifel ist es ein Konflikt.
  #
  # Der Auftrag (base) trägt dafür den gesehenen Stand:
  #   updated_on, stamps  die Änderungsstempel des Tickets und der Unteraufgaben, die mitgelöscht würden
  #   descendants         deren Nummern – alles, dessen Löschen die Person entschieden hat, und nichts sonst
  #   mark                die Verlaufsmarke des ganzen Stands (TreeBuilder: journal_mark)
  #   project_id          das Projekt, in dem das Ticket lag
  #   seen                { fields: [Name], rows: { Nummer: [Wert] } }: je Ticket seine Zeile – die Kernwerte, die
  #                       Zählung der Fassungen (lock_version), die Verlaufsmarke DIESES Tickets (journal: höchste
  #                       Nummer, Zahl der Einträge, bearbeitete Notizen) und die des Stands, in dem die Person über das
  #                       Ticket entschied (mark). Kennt die Karte aus einem älteren Entwurf keine Zeile, steht dort nur
  #                       diese Marke oder null; dann gilt für das Ticket, was unten für die älteren Aufträge gilt.
  #   leaving             die Unteraufgaben, die die Person herauszieht (mit allem, was unter ihnen hängt)
  #
  # Die Regel je Ticket (changed?):
  #   1. Ein Eintrag eines anderen über der Marke des Tickets ist eine fremde Änderung – auch ein bloßer Kommentar oder
  #      eine Beziehung. Ebenso ein Eintrag, der erst nach dem Laden mit einer niedrigeren Nummer sichtbar wurde (die
  #      Zahl der Einträge stimmt nicht mehr), und eine Notiz, die jemand anderes seither bearbeitet hat.
  #   2. Sonst: Stempel, Fassung und alle Kernwerte sind die gesehenen – unverändert.
  #   3. Hat jemand anderes seither ein Oberticket in ein anderes Projekt verschoben, kann es die Unteraufgaben
  #      mitgenommen haben, ohne Eintrag, auch hin und zurück: Konflikt.
  #   4. Jeder abweichende Kernwert braucht eine eigene Erklärung (explained?): einen eigenen Eintrag am Ticket, der
  #      genau diesen Wert gesetzt hat, oder eine eigene Änderung, aus der Redmine ihn ohne Eintrag ableitet – die
  #      Mitnahme in ein anderes Projekt, die Verschiebung über einen Vorgänger (DateCauses). Ein eigener Eintrag zu
  #      einem anderen Feld erklärt nichts. Ein hochgerechneter Wert erklärt sich selbst, wenn er genau aus den
  #      Unteraufgaben folgt: Was dort Fremdes geschah, fällt an ihnen auf. Weicht kein Wert ab und hat sich das Ticket
  #      doch bewegt, genügt eine eigene Spur (own_trace?).
  #
  # Zwischen dieser Prüfung und dem Löschen ändert niemand mehr etwas: Der Aufrufer hält die Tickets des Baums gesperrt
  # (TreeLock), und die Einträge ihres Verlaufs sperrt diese Prüfung beim Lesen.
  #
  # Zwei ältere Formen des Auftrags nennen weniger und löschen darum nie mehr als damals:
  #   ohne seen (Bündel 1.1.2)                    Marke und Projekt; die Marke gilt für alle Tickets zusammen
  #   ohne mark (Bündel bis 1.1.1)                nur die Stempel: Sie müssen stimmen (siehe only_own?)
  class SeenCheck
    # Die verglichenen Kernwerte: alles, was die Karte je Ticket führt.
    FIELDS = (TreeBuilder::ISSUE_COLUMNS - %w[id updated_on]).freeze
    # Größer wird die Nummer eines Verlaufseintrags nicht: Was darüber liegt, ist keine Marke.
    MAX_MARK = (2**62) - 1
    # Was Redmine aus den Unteraufgaben hochrechnet, wenn die Einstellung es sagt.
    ROLLED_UP = { 'start_date' => 'parent_issue_dates', 'due_date' => 'parent_issue_dates',
                  'priority_id' => 'parent_issue_priority', 'done_ratio' => 'parent_issue_done_ratio' }.freeze
    # Welche Felder einer Unteraufgabe diese Werte bestimmen.
    ROLLED_FROM = %w[start_date due_date priority_id status_id done_ratio estimated_hours child_id].freeze

    # values: die Zeile; nil, wenn der Auftrag nur Stempel und Marke nennt
    Seen = Struct.new(:stamp, :mark, :count, :edits, :version, :values)
    Entry = Struct.new(:id, :user_id, :editor_id, :created_on)

    # Ist der gesehene Stand brauchbar aufgebaut? (Was darin fehlt, ist kein Fehler, sondern wird zum Konflikt.)
    def self.usable?(base)
      return false unless base['updated_on'].is_a?(String) && base['descendants'].is_a?(Array) && base['stamps'].is_a?(Hash)
      return true unless base.key?('seen')

      seen = base['seen']
      (base['leaving'].nil? || base['leaving'].is_a?(Array)) && seen.is_a?(Hash) && seen['fields'].is_a?(Array) && seen['fields'].all?(String) &&
        seen['rows'].is_a?(Hash) && seen['rows'].values.all? { |row| row.nil? || row.is_a?(Array) || row.is_a?(Integer) }
    end

    # issue, descendants: das Ticket und alles, was jetzt darunter hängt. stamps: die Stempel vor diesem Stapel
    # ({ Nummer => Zeit }) – für die älteren Formen, die eine eigene Änderung im selben Stapel sonst nicht erklären könnten.
    def initialize(user, issue, descendants, base, stamps = {})
      @user = user
      @issue = issue
      @descendants = descendants
      @base = base
      @stamps = stamps
      @mark = mark_of(base['mark'])
      @rows = base['seen'] && base['seen']['rows']
      @parent = [issue, *issue.ancestors, *descendants].to_h { |item| [item.id, item.parent_id] }
    end

    # Ein Auftrag aus einem Bündel, das die Verlaufsmarke noch nicht kennt (bis 1.1.1)?
    def outdated?
      !@base.key?('mark')
    end

    # Was unter dem Ticket hängt, ohne dass die Person sein Löschen entschieden hat – und ohne dass sie es herauszieht.
    def unseen
      remaining - staying
    end

    # Was nicht mehr unter dem Ticket hängt, obwohl die Person es dort mitlöschen wollte.
    def gone
      @base['descendants'].grep(Integer) - @descendants.map(&:id)
    end

    # Hat jemand anderes davon etwas herausgezogen? Sah er das Oberticket nicht, steht das nur an dem herausgezogenen Ticket.
    def pulled_out_by_other?
      return false if @rows.nil? || @mark.nil? || gone.empty?

      Journal.where(journalized_type: 'Issue', journalized_id: gone).where(above_mark(@mark)).where.not(user_id: own_id)
             .joins(:details).exists?(journal_details: { property: 'attr', prop_key: 'parent_id', old_value: @rows.keys })
    end

    # Was die Person aus dem Ast herauszieht und noch darunter hängt, samt dem, was unter ihm hängt.
    def staying
      @staying ||= begin
        tops = @descendants.select { |item| Array(@base['leaving']).include?(item.id) }
        remaining & tops.flat_map { |top| [top.id, *under(top).map(&:id)] }
      end
    end

    # Konflikt? Gefragt wird nach dem Ticket selbst oder nach einem, das mitgelöscht würde.
    def changed?(issue)
      seen = seen_of(issue)
      return true unless seen
      return moved?(issue, seen) || differing(issue, seen).any? || foreign_since?(issue, seen) if seen.mark.nil?
      return true if entries_above(issue, seen).any? { |entry| !own?(entry.user_id) } || late_entry?(issue, seen) || note_edited?(issue, seen)
      return true if seen.values.nil? && moves_above(issue).any? { |user_id, _| !own?(user_id) }

      fields = differing(issue, seen)
      return false if fields.empty? && !moved?(issue, seen)
      return true if moves_above(issue).any? { |user_id, _| !own?(user_id) }

      fields.any? ? !fields.all? { |field| explained?(issue, seen, field) } : !own_trace?(issue, seen)
    end

    # Nur für einen Auftrag ohne Marke, dessen Stempel nicht mehr stimmen: Ist nach der Uhr belegt, dass seither nur
    # die Person selbst etwas geändert hat? Dann braucht sie keine Frage, sondern eine neu geladene Seite (Punkt 17).
    # Streng, weil das ältere Bündel nach einer Absage beim nächsten Speichern mit dem Stand von jetzt löscht: Was
    # jemand anderes geändert haben kann, bleibt ein Konflikt.
    def only_own?
      moved = [@issue, *@descendants].select { |issue| (seen = seen_of(issue)).nil? || moved?(issue, seen) }
      from = moved.to_h { |issue| [issue.id, time_of(seen_of(issue)&.stamp)] }
      return false if from.empty? || from.values.any?(&:nil?)

      since = moved.to_h { |issue| [issue.id, entries_since(issue, from[issue.id])] }
      return false if since.values.flatten.any? { |entry| !own?(entry.user_id) }
      return false unless moved.all? { |issue| [issue, *under(issue)].any? { |item| since[item.id].present? } }

      scope = Journal.where(Journal.arel_table[:created_on].gteq(from.values.min))
      return false if project_moved_by_other?(scope)

      causes = DateCauses.new(moved.map(&:id), scope, method(:own?))
      moved.none? { |issue| causes.foreign?(issue.id) }
    end

    private

    # --- Der gesehene Stand ---

    def mark_of(value)
      value if value.is_a?(Integer) && value.between?(0, MAX_MARK)
    end

    def time_of(text)
      Time.iso8601(text) if text.is_a?(String)
    rescue ArgumentError
      nil
    end

    # Der Stand, in dem die Person dieses Ticket sah; nil, wenn der Auftrag ihn nicht brauchbar nennt.
    def seen_of(issue)
      stamp = issue == @issue ? @base['updated_on'] : @base['stamps'][issue.id.to_s]
      return (Seen.new(stamp, @mark) if stamp) if @rows.nil?

      row = @rows.fetch(issue.id.to_s) { return }
      return (Seen.new(stamp, mark_of(row)) if stamp) unless row.is_a?(Array)

      values = @base['seen']['fields'].zip(row).to_h
      mark, count, edits = values['journal'] if values['journal'].is_a?(Array)
      return unless @mark && mark_of(mark) && mark_of(count) && (edits.nil? || (edits.is_a?(Array) && edits.all?(Array)))

      Seen.new(stamp, mark, count, edits.to_a.to_h { |edit| edit.first(2) }, values['lock_version'], values)
    end

    def remaining
      @descendants.map(&:id) - @base['descendants']
    end

    # --- Was sich unterscheidet ---

    # Der Stempel ist nur sekundengenau; die Zählung der Fassungen bewegt sich mit jedem Speichern, auch ohne Eintrag.
    def moved?(issue, seen)
      return !same_time?(@stamps[issue.id] || issue.updated_on, seen.stamp) if seen.values.nil?

      !same_time?(issue.updated_on, seen.stamp) || issue.lock_version != seen.version
    end

    # Verglichen wird, was in der Datenbank steht: Dort speichert Redmine die Ortszeit des Servers. Am Ende der Sommerzeit
    # gibt es eine Stunde zweimal, und welche von beiden gemeint war, liest dieselbe Verbindung einmal so und einmal so.
    def same_time?(time, seen)
      seen = time_of(seen) or return false
      stored = ->(value) { (ActiveRecord.default_timezone == :utc ? value.getutc : value.getlocal).strftime('%F %T') }
      stored.call(time) == stored.call(seen)
    end

    # Die Kernwerte, die jetzt anders sind als gesehen. Ein Feld, das der Tracker nicht führt, ist nirgends zu sehen:
    # Hat Redmine es beim Speichern geleert, ist das keine Änderung.
    def differing(issue, seen)
      if seen.values.nil?
        return [] unless issue == @issue && @base.key?('project_id')

        return @base['project_id'] == issue.project_id ? [] : ['project_id']
      end
      now = values_of(issue)
      fields = FIELDS.reject { |field| seen.values.key?(field) && seen.values[field] == now[field] }
      fields.reject { |field| [nil, 0].include?(now[field]) && disabled?(issue, field) }
    end

    # Dieselbe Form wie in den Kartendaten (TreeBuilder#issue_hash).
    def values_of(issue)
      @values ||= {}
      @values[issue.id] ||= FIELDS.to_h do |field|
        value = issue.read_attribute(field)
        [field, value.is_a?(Date) ? value.to_s : value]
      end
    end

    def disabled?(issue, field)
      @disabled ||= {}
      (@disabled[issue.tracker_id] ||= issue.tracker&.disabled_core_fields || []).include?(field)
    end

    # --- Was es erklärt ---

    def explained?(issue, seen, field)
      value = values_of(issue)[field]
      return true if set_by_me?(issue, seen, field, value)

      case field
      when 'project_id' then carried_by_me?(issue)
      # Eine Version, die im neuen Projekt nicht gilt, entfernt Redmine beim Mitnehmen.
      when 'fixed_version_id' then value.nil? && carried_by_me?(issue)
      when 'start_date', 'due_date' then rolled_up?(issue, field) || moved_by_me?(issue)
      when 'priority_id' then rolled_up?(issue, field) || left_over?(issue, field) || all_closed_by_me?(issue)
      when 'done_ratio' then value == ratio_of_status(issue) || rolled_up?(issue, field) || left_over?(issue, field)
      else false
      end
    end

    # Der letzte Eintrag über der Marke zu diesem Feld hat genau den Wert gesetzt, der jetzt dasteht. (Fremde Einträge
    # gibt es dort nicht mehr: siehe changed?.)
    def set_by_me?(issue, seen, field, value)
      ids = entries_above(issue, seen).map(&:id)
      detail = details.select { |journal_id, name, _| name == field && ids.include?(journal_id) }.max_by(&:first)
      return false unless detail

      set = detail.last
      value.is_a?(Float) && set.present? ? set.to_f == value : set.to_s == value.to_s
    end

    # Habe ich ein Oberticket in das Projekt verschoben, in dem das Ticket jetzt liegt?
    def carried_by_me?(issue)
      moves_above(issue).any? { |user_id, project| own?(user_id) && project == issue.project_id.to_s }
    end

    def derived?(field)
      Setting.public_send(ROLLED_UP.fetch(field)) == 'derived'
    end

    # Steht am Ticket genau, was sich aus seinen Unteraufgaben ergibt? Dann sagt der Wert nichts, was nicht dort steht –
    # und jede von ihnen wird für sich geprüft.
    def rolled_up?(issue, field)
      children = derived?(field) ? children_of(issue) : []
      children.any? && values_of(issue)[field] == roll_up(children, field)
    end

    def children_of(issue)
      @children ||= @descendants.group_by(&:parent_id)
      @children.fetch(issue.id, [])
    end

    # Wie Issue#recalculate_attributes_for.
    def roll_up(children, field)
      case field
      when 'start_date', 'due_date'
        dates = [children.filter_map(&:start_date).min, children.filter_map(&:due_date).max]
        dates.reverse! if dates.all? && dates.last < dates.first
        dates[field == 'start_date' ? 0 : 1]&.to_s
      when 'priority_id'
        position = children.reject { |child| closed?(child) }.filter_map { |child| priorities[child.priority_id] }.max
        position ? priorities.key(position) : IssuePriority.default&.id
      when 'done_ratio' then ratio(children)
      end
    end

    # Der Fortschritt der Unteraufgaben, gewichtet mit ihrem Aufwand samt allem darunter.
    def ratio(children)
      hours = children.map { |child| [child, *under(child)].sum { |item| item.estimated_hours.to_f } }
      known = hours.select(&:positive?)
      average = known.any? ? Rational(known.sum.to_s) / known.size : Rational(1)
      weights = hours.map { |sum| sum.positive? ? Rational(sum.to_s) : average }
      done = children.each_with_index.sum { |child, at| weights[at] * (closed?(child) ? 100 : child.done_ratio.to_i) }
      Rational(done, average * children.size).floor
    end

    def closed?(issue)
      @closed ||= IssueStatus.where(is_closed: true).pluck(:id).to_set
      @closed.include?(issue.status_id)
    end

    # { Priorität => Platz }
    def priorities
      @priorities ||= IssuePriority.pluck(:id, :position).to_h
    end

    # Sind alle Unteraufgaben erledigt und gibt es keine Standardpriorität, lässt Redmine die Priorität stehen, wie sie
    # zuletzt hochgerechnet war. Kam das von mir?
    def all_closed_by_me?(issue)
      children = derived?('priority_id') ? children_of(issue) : []
      children.any? && children.all? { |child| closed?(child) } && IssuePriority.default.nil? && own_change?(under(issue), %w[priority_id status_id child_id])
    end

    # Hatte das Ticket Unteraufgaben, und ich habe ihm die letzte genommen? Dann bleibt stehen, was zuletzt hochgerechnet war.
    def left_over?(issue, field)
      derived?(field) && under(issue).empty? && own_change?([issue], %w[child_id])
    end

    # Habe ich – und niemand sonst – etwas getan, das Redmine als Verschiebung dieses Tickets weitergibt? Dann steht es
    # auch da, wo die Vorgänger es haben wollen. (Hat es seine Unteraufgaben verloren, steht dort ihr letzter Termin.)
    def moved_by_me?(issue)
      return false unless date_causes.own?(issue.id) && !date_causes.foreign?(issue.id)

      left_over?(issue, 'start_date') || date_causes.settled?(issue.id, issue.start_date)
    end

    # Den Fortschritt gibt der Status vor (Einstellung), nicht das Feld.
    def ratio_of_status(issue)
      issue.status&.default_done_ratio if Issue.use_status_for_done_ratio?
    end

    # Kein Kernwert weicht ab, und doch hat sich das Ticket bewegt: Zeigt der Verlauf, dass ich es war?
    def own_trace?(issue, seen)
      return true if entries_above(issue, seen).any? || carried_by_me?(issue)
      return under(issue).any? { |item| entries_above(item, seen_of(item)).any? { |entry| own?(entry.user_id) } } if seen.values.nil?

      own_change?([issue], %w[child_id]) || own_change?(under(issue), ROLLED_FROM) || moved_by_me?(issue)
    end

    # --- Der Verlauf ---

    # Eigene Einträge hat nur, wer angemeldet ist: Ohne Anmeldung teilen sich alle denselben Benutzer.
    def own?(user_id)
      @user.logged? && user_id == @user.id
    end

    def own_id
      @user.logged? ? @user.id : 0
    end

    def above_mark(mark)
      Journal.arel_table[:id].gt(mark)
    end

    # Alle Einträge dieser Tickets, nach Ticket. Gesperrt gelesen: Wer gerade eine Notiz bearbeitet, fasst das Ticket nicht
    # an – auf ihn wird hier gewartet.
    def entries
      @entries ||= Journal.where(journalized_type: 'Issue', journalized_id: [@issue, *@descendants].map(&:id)).order(:id).lock
                          .pluck(:journalized_id, :id, :user_id, :updated_by_id, :created_on)
                          .each_with_object(Hash.new { |hash, key| hash[key] = [] }) { |(id, *entry), all| all[id] << Entry.new(*entry) }
    end

    def entries_above(issue, seen)
      return [] unless seen&.mark

      entries[issue.id].select { |entry| entry.id > seen.mark }
    end

    # Einträge ab der Sekunde des gesehenen Stempels. Der erste darin gehört zum gesehenen Stand: Er hat ihn gesetzt.
    def entries_since(issue, time)
      since = entries[issue.id].select { |entry| entry.created_on >= time }
      since.first && since.first.created_on < time + 1 ? since.drop(1) : since
    end

    # Kennt der Entwurf nur den Stempel: Steht seither ein fremder Eintrag im Verlauf? Eine Beziehung bewegt den Stempel nicht.
    # (Das Bündel 1.1.1 selbst fragt wie früher nur nach dem Stempel.)
    def foreign_since?(issue, seen)
      @rows.present? && entries_since(issue, time_of(seen.stamp)).any? { |entry| !own?(entry.user_id) }
    end

    # Ein Eintrag, der seine Nummer vor dem Laden bekam und erst danach festgeschrieben wurde.
    def late_entry?(issue, seen)
      seen.count && entries[issue.id].count { |entry| entry.id <= seen.mark } != seen.count
    end

    # Hat jemand anderes eine Notiz bearbeitet, die im gesehenen Stand noch nicht (oder nicht so) bearbeitet war?
    def note_edited?(issue, seen)
      return false unless seen.values

      entries[issue.id].any? do |entry|
        entry.editor_id && !own?(entry.editor_id) && %i[time text].none? { |form| notes_edited(form)[entry.id] == seen.edits[entry.id] }
      end
    end

    # Die Notizen, die jemand anderes zuletzt bearbeitet hat: { Eintrag => Prüfwert }. In welcher Form der gesehene Stand
    # ihn nennt, hing davon ab, wie frisch die Bearbeitung damals war (TreeBuilder.note_prints). Gesperrt gelesen wie die Einträge:
    # Sonst stünde hier unter REPEATABLE READ noch der Text von vor dem Warten.
    def notes_edited(form)
      @notes_edited ||= {}
      @notes_edited[form] ||= begin
        ids = entries.values.flatten.filter_map { |entry| entry.id if entry.editor_id && !own?(entry.editor_id) }
        ids.empty? ? {} : TreeBuilder.note_prints(Journal.where(id: ids).lock, form).to_h { |_, id, print| [id, print] }
      end
    end

    # [[Eintrag, Feld, Wert]] zu den Einträgen über den Marken.
    def details
      @details ||= begin
        ids = [@issue, *@descendants].flat_map { |issue| entries_above(issue, seen_of(issue)).map(&:id) }
        JournalDetail.where(journal_id: ids, property: 'attr').order(:id).pluck(:journal_id, :prop_key, :value)
      end
    end

    # Habe ich an einem dieser Tickets eines dieser Felder geändert? (Über den Marken; fremde Einträge dort sind ohnehin
    # ein Konflikt.)
    def own_change?(issues, names)
      @changed ||= begin
        owner = [@issue, *@descendants].flat_map { |issue| entries_above(issue, seen_of(issue)).map { |entry| [entry.id, issue.id] } }.to_h
        details.each_with_object(Hash.new { |hash, key| hash[key] = Set.new }) { |(id, name, _), all| all[owner[id]] << name }
      end
      issues.any? { |issue| names.any? { |name| @changed[issue.id].include?(name) } }
    end

    # Was unter diesem Ticket hängt.
    def under(issue)
      return @descendants if issue == @issue

      @under ||= {}
      @under[issue.id] ||= @descendants.select { |item| item.lft > issue.lft && item.rgt < issue.rgt }
    end

    # Projektwechsel über der Marke, die dieses Ticket mitnehmen konnten: [[Benutzernummer, neues Projekt]]. Mitgenommen
    # wird, was in dem Augenblick darunter hängt – also zählt, unter welchem Oberticket der Ast wann hing (carriers).
    # Ein Auftrag ohne gesehene Zeilen fragt wie in 1.1.2 nur nach den Obertickets von jetzt, dort nach jedem Wechsel.
    def moves_above(issue)
      return carriers(issue.id, decided_at(issue), Float::INFINITY) if @rows

      found = []
      parent = @parent[issue.id]
      while parent
        found.concat(moves_of(parent, @mark, Float::INFINITY))
        parent = @parent[parent]
      end
      found
    end

    # Die Marke des Stands, in dem die Person über dieses Ticket entschied; nennt der Auftrag sie nicht, die kleinste.
    def decided_at(issue)
      seen = seen_of(issue)
      return seen&.mark || @mark unless seen&.values

      [mark_of(seen.values['mark']) || @mark, @mark].max
    end

    # Die Projektwechsel der Obertickets, unter denen das Ticket zwischen diesen beiden Einträgen hing. Jedes Umhängen
    # steht mit dem bisherigen Oberticket im Verlauf; seither gilt das nächste, zuletzt das von jetzt.
    def carriers(id, from, to)
      found = []
      visit = lambda do |parent, first, last|
        found.concat(moves_of(parent, first, last), carriers(parent, first, last)) if parent && first < last
      end
      history(id).select { |entry| entry.first > from && entry[2] == 'parent_id' }.each do |number, _, _, former, _|
        visit.call(former&.to_i, from, [number, to].min)
        from = [number, to].min
      end
      visit.call(parent_of(id), from, to)
      found
    end

    def moves_of(id, from, to)
      history(id).filter_map { |number, user_id, name, _, value| [user_id, value] if name == 'project_id' && number > from && number < to }
    end

    def parent_of(id)
      @parent.fetch(id) { @parent[id] = Issue.where(id: id).pick(:parent_id) }
    end

    # Hat jemand anderes in diesen Einträgen das Ticket, etwas darunter oder ein Oberticket in ein anderes Projekt verschoben?
    def project_moved_by_other?(scope)
      scope.where(journalized_type: 'Issue', journalized_id: @parent.keys).where.not(user_id: own_id).joins(:details)
           .exists?(journal_details: { property: 'attr', prop_key: 'project_id' })
    end

    # Umhängen und Projektwechsel eines Tickets über der Marke: [[Nummer, Benutzernummer, Feld, alter, neuer Wert]].
    def history(id)
      @history ||= load_history(@parent.keys)
      @history.fetch(id) { @history[id] = load_history([id])[id] }
    end

    def load_history(ids)
      rows = Journal.where(journalized_type: 'Issue', journalized_id: ids).where(above_mark(@mark)).joins(:details)
                    .where(journal_details: { property: 'attr', prop_key: %w[parent_id project_id] }).order(:id)
                    .pluck(:journalized_id, :id, :user_id, *%w[prop_key old_value value].map { |name| "#{JournalDetail.table_name}.#{name}" })
      ids.index_with { [] }.merge(rows.group_by(&:first).transform_values { |list| list.map { |row| row.drop(1) } })
    end

    def date_causes
      @date_causes ||= DateCauses.new([@issue, *@descendants].map(&:id), Journal.where(above_mark(@mark)), method(:own?))
    end
  end
end
