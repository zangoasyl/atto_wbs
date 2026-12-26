# frozen_string_literal: true

module AttoWbs
  # Wendet die gesammelten Änderungen einer Karte an: jede einzeln, über
  # Redmines Issue-Modell und mit den Rechten der Person. Eine gescheiterte
  # Änderung hält die anderen nicht auf; je Änderung gibt es ein Ergebnis in
  # der Reihenfolge der Eingabe.
  #
  # Reihenfolge der Ausführung: erst anlegen (Obertickets vor Unteraufgaben),
  # dann ändern, zuletzt löschen. Jede Änderung läuft in einer eigenen
  # Transaktion; scheitert sie, bleibt von ihr nichts zurück. Scheitert erst
  # etwas, das Redmine nach dem Festschreiben tut, bleibt das Ergebnis, wie es
  # ist (siehe Commit).
  #
  # Zwei Fehler beenden den ganzen Stapel, statt zum Ergebnis einer Änderung
  # zu werden: SaveLog::GivenUp – jemand hat dieses Speichern für abgebrochen
  # erklärt, nichts darf mehr dazukommen – und Commit::Uncertain – ob die
  # letzte Änderung gilt, weiß niemand.
  class ChangeApplier
    FIELDS = (%w[project_id parent_id] + IssueFields::SIMPLE).freeze
    # Der Schlüssel, unter dem die Karte ein neues Ticket führt. Nur einen solchen nennt auch das Ergebnis.
    NEW_KEY = /\An\d{1,9}\z/
    # So oft wird eine Änderung angesetzt, die einem gleichzeitigen Speichern in die Quere kam.
    ATTEMPTS = 4

    # Die Änderung ist fehlerhaft aufgebaut.
    class Invalid < StandardError; end

    # Die Änderung hängt an einer anderen, die nicht gelungen ist.
    class Skip < StandardError; end

    # Die Änderung wird mit diesen Meldungen abgelehnt.
    class Reject < StandardError
      attr_reader :messages

      def initialize(*messages)
        @messages = messages
        super(messages.join(' '))
      end
    end

    # before_each: wird zu Beginn der Transaktion jeder Änderung gerufen (SaveLog#once); eine Ausnahme daraus
    # nimmt sie zurück.
    def initialize(project, user = User.current, controller: nil, before_each: nil)
      @project = project
      @user = user
      @controller = controller
      @before_each = before_each
      @scope = MapScope.new(project, user)
    end

    # changes: Array aus eingelesenem JSON (Zeichenketten als Schlüssel).
    # Liefert je Änderung einen Hash mit :key und :status.
    def call(changes)
      previous_user = User.current
      User.current = @user
      prepare(changes)
      run_creates
      run('update') { |change| apply_update(change) }
      run('delete') { |change| apply_delete(change) }
      @changes.each_with_index { |change, index| @results[index] ||= finish(change, invalid) }
      @results
    ensure
      User.current = previous_user
    end

    private

    def prepare(changes)
      @changes = changes
      @results = Array.new(changes.size)
      @created = {}
      @failed_keys = Set.new
      @tree_lock = TreeLock.new
      keys = indexes_of('create').map { |index| [changes[index]['key'], index] }
      @new_keys = keys.reverse.to_h
      @duplicate_keys = keys.map(&:first).tally.select { |_, count| count > 1 }.keys.to_set
      # Stempel vor dem Stapel: Ein älteres Bündel nennt beim Löschen nur sie. Eigene Änderungen im selben Stapel
      # berühren auch Obertickets und dürften dann nicht als fremde zählen (siehe SeenCheck).
      delete_ids = indexes_of('delete').flat_map do |index|
        base = changes[index]['base']
        [changes[index]['id'], *(base['descendants'] if base.is_a?(Hash) && base['descendants'].is_a?(Array))]
      end
      @delete_stamps = Issue.where(id: delete_ids.grep(Integer)).pluck(:id, :updated_on).to_h
    end

    def indexes_of(operation)
      @changes.each_index.select { |index| @changes[index].is_a?(Hash) && @changes[index]['op'] == operation }
    end

    def run(operation)
      indexes_of(operation).each do |index|
        @results[index] = guarded(@changes[index]) { yield @changes[index] }
      end
    end

    # Neue Tickets in Abhängigkeitsreihenfolge: ein Ticket erst, wenn über
    # sein neues Oberticket entschieden ist.
    def run_creates
      pending = indexes_of('create')
      loop do
        ready = pending.reject { |index| waiting_for_parent?(@changes[index]) }
        break if ready.empty?

        ready.each do |index|
          change = @changes[index]
          @results[index] = guarded(change) { apply_create(change) }
          @failed_keys << change['key'] unless @results[index][:status] == 'created'
        end
        pending -= ready
      end
      pending.each { |index| @failed_keys << @changes[index]['key'] }
    end

    def waiting_for_parent?(change)
      attrs = change['attrs']
      parent = attrs['parent_id'] if attrs.is_a?(Hash)
      parent.is_a?(String) && @new_keys.key?(parent) && @results[@new_keys[parent]].nil?
    end

    # Führt eine Änderung in ihrer eigenen Transaktion aus und übersetzt jeden
    # Ausgang in ein Ergebnis.
    def guarded(change)
      attempts = 0
      begin
        attempts += 1
        result = nil
        Commit.run do
          @before_each&.call
          result = yield
          raise ActiveRecord::Rollback unless %w[created updated deleted unchanged].include?(result[:status])
        end
      rescue SaveLog::GivenUp, Commit::Uncertain
        raise
      rescue ActiveRecord::StaleObjectError
        retry if attempts < 2
        result = changed_meanwhile(change)
      rescue ActiveRecord::StatementInvalid => e
        # Hat die Datenbank die ganze Änderung zurückgenommen, weil zwei sich im Weg standen (Retry): noch einmal von
        # vorn, jetzt am Stand des anderen. Dann steht da, was wirklich ist – etwa der Konflikt.
        in_the_way = Retry.again?(e)
        if in_the_way && attempts < ATTEMPTS
          Retry.wait(Retry::PAUSES[attempts - 1])
          retry
        end
        result = in_the_way && change['op'] == 'delete' ? changed_meanwhile(change) : failed(e)
      rescue Invalid
        result = invalid
      rescue Skip
        result = { status: 'skipped', reason: 'parent_failed' }
      rescue Reject => e
        result = { status: 'rejected', errors: e.messages }
      rescue StandardError => e
        result = failed(e)
      end
      finish(change, result)
    end

    # Jemand anderes war jedes Mal schneller. (Beim Löschen steht am Grund, was die Person liest.)
    def changed_meanwhile(change)
      { status: 'conflict', **(change['op'] == 'delete' ? { reason: 'changed' } : {}) }
    end

    # Nichts ist gespeichert: weil jemand anderes die Tickets zu lange festhält – oder aus einem Grund, den niemand kennt.
    def failed(error)
      return unexpected(error) unless TreeLock.gave_up?(error)

      @tree_lock.impatient!
      Rails.logger.warn("attoWBS: gewartet und aufgegeben: #{error.class}: #{error.message}")
      rejected(:busy)
    end

    def unexpected(error)
      Rails.logger.error("attoWBS: #{error.class}: #{error.message}\n#{Array(error.backtrace).first(15).join("\n")}")
      rejected(:internal)
    end

    def finish(change, result)
      { key: key_of(change) }.merge(result)
    end

    def key_of(change)
      return nil unless change.is_a?(Hash)
      return (change['key'] if change['key'].is_a?(String) && change['key'].match?(NEW_KEY)) if change['op'] == 'create'

      "i#{change['id']}" if change['id'].is_a?(Integer)
    end

    # --- Anlegen ---

    def apply_create(change)
      key, attrs = change.values_at('key', 'attrs')
      raise Invalid unless key.is_a?(String) && key.match?(NEW_KEY) && !@duplicate_keys.include?(key)
      raise Invalid unless attrs.is_a?(Hash) && known_fields?(attrs.keys)

      # Eine Unteraufgabe entsteht im Projekt ihres Obertickets, wie es jetzt
      # in Redmine steht. Wechselt das Oberticket im selben Stapel das Projekt,
      # nimmt Redmine sie danach mit.
      parent = attrs['parent_id'] && find_parent(attrs['parent_id'])
      project = parent ? parent.project : @scope.project(attrs['project_id'])
      raise Reject, message(:project_not_in_map) unless project && @scope.project(project.id)
      raise Reject, message(:not_allowed_add) unless @user.allowed_to?(:add_issues, project)

      wanted = normalized(attrs.except('project_id', 'parent_id'))
      wanted['parent_id'] = parent.id if parent
      issue = build_issue(project)
      save_with_hooks(issue, wanted, :new)
      @created[key] = issue.id
      { status: 'created', id: issue.id }
    end

    # Wie IssuesController#build_new_issue.
    def build_issue(project)
      issue = Issue.new
      issue.project = project
      issue.author = @user
      issue.start_date ||= @user.today if Setting.default_issue_start_date_to_creation_date?
      issue
    end

    # --- Ändern ---

    def apply_update(change)
      id, base, attrs = change.values_at('id', 'base', 'attrs')
      raise Invalid unless id.is_a?(Integer) && base.is_a?(Hash) && attrs.is_a?(Hash) && attrs.any?
      raise Invalid unless known_fields?(attrs.keys) && (attrs.keys - base.keys).empty?

      issue = @scope.issues.find_by(id: id) or return { status: 'gone' }
      todo, conflicts = compare(issue, base, attrs)
      return { status: 'conflict', fields: conflicts } if conflicts.any?
      return { status: 'unchanged' } if todo.empty?
      raise Reject, message(:not_allowed_edit) unless issue.attributes_editable?(@user)

      check_parent(issue, todo) if todo.key?('parent_id')
      check_project(issue, todo) if todo.key?('project_id')
      issue.init_journal(@user)
      save_with_hooks(issue, todo, :edit)
      { status: 'updated' }
    end

    # Vergleicht je Feld gewünschten Wert, Stand in Redmine und Stand beim
    # Laden der Karte. Liefert [zu setzende Felder, Konflikte].
    def compare(issue, base, attrs)
      wanted = normalized(attrs.except('parent_id'))
      was = normalized(base.slice(*wanted.keys))
      if attrs.key?('parent_id')
        raise Invalid unless base['parent_id'].nil? || base['parent_id'].is_a?(Integer)

        wanted['parent_id'] = parent_id_for(attrs['parent_id'])
        was['parent_id'] = base['parent_id']
      end

      todo = {}
      conflicts = {}
      wanted.each do |field, value|
        current = current_value(issue, field)
        next if current == value

        if current == was[field]
          todo[field] = value
        elsif lacks_custom_field?(issue, field)
          # Kein Konflikt um ein Feld, das das Ticket nicht hat: Er verriete
          # Namen und Verlauf eines Feldes, das die Person vielleicht nicht sehen darf.
          raise Reject, message(:field_not_allowed, field: field_name(field, issue))
        else
          conflicts[field] = conflict_detail(issue, field, value, current)
        end
      end
      [todo, conflicts]
    end

    # Stand eines Feldes in Redmine. Ein benutzerdefiniertes Feld, das das
    # Ticket hat, die Person aber nicht sehen darf, wird abgelehnt, bevor sein
    # Wert in einen Vergleich oder eine Antwort gerät. Hat das Ticket das Feld
    # nicht (anderer Tracker), gilt es als leer; ob es sich setzen lässt,
    # zeigt sich beim Speichern.
    def current_value(issue, field)
      return IssueFields.read(issue, field) unless IssueFields.custom?(field)

      custom = custom_field(field)
      return IssueFields.read_custom(issue, custom) if issue.visible_custom_field_values(@user).any? { |v| v.custom_field_id == custom.id }
      raise Reject, message(:field_not_allowed, field: field_name(field, issue)) if issue.available_custom_fields.include?(custom)

      custom.multiple? ? [] : nil
    end

    def lacks_custom_field?(issue, field)
      IssueFields.custom?(field) && issue.available_custom_fields.exclude?(custom_field(field))
    end

    # Wer hat das Feld zuletzt geändert? Steht in der Historie des Tickets.
    def conflict_detail(issue, field, mine, theirs)
      custom = IssueFields.custom?(field)
      key = custom ? { property: 'cf', prop_key: IssueFields.custom_id(field).to_s } : { property: 'attr', prop_key: field }
      journal = Journal.joins(:details)
                       .where(journalized_type: 'Issue', journalized_id: issue.id)
                       .where(journal_details: key)
                       .order(:id).last
      detail = { mine: mine, theirs: theirs, by: journal&.user&.name, at: journal&.created_on&.utc&.iso8601 }
      detail[:label] = field_name(field, issue) if custom
      detail
    end

    # Ein neues Oberticket muss in der Karte liegen. Kommt kein Projekt mit,
    # bleibt das Ticket in seinem Projekt – dann muss das Oberticket dort
    # liegen. Sonst geriete ein Ticket still unter ein Oberticket eines
    # anderen Projekts, etwa weil Redmine es kurz vorher mit seinem alten
    # Oberticket in ein anderes Projekt mitgenommen hat.
    def check_parent(issue, todo)
      parent_id = todo['parent_id']
      return if parent_id.nil? || parent_id == issue.parent_id

      project_id = @scope.issues.where(id: parent_id).pick(:project_id)
      raise Reject, message(:parent_not_found) unless project_id
      raise Reject, message(:project_mismatch) unless todo.key?('project_id') || project_id == issue.project_id
    end

    # attoWBS trennt Ober- und Unterticket nie selbst über Projektgrenzen:
    # Ein Ticket wechselt nur in das Projekt seines (neuen) Obertickets. Passt
    # das nicht, ist die Änderung am Oberticket vorher gescheitert.
    def check_project(issue, todo)
      raise Reject, message(:project_not_in_map) unless @scope.project(todo['project_id'])

      parent_id = todo.fetch('parent_id', issue.parent_id)
      return if parent_id.nil?
      raise Skip unless Issue.where(id: parent_id).pick(:project_id) == todo['project_id']
    end

    # --- Löschen ---

    # Redmine löscht Unteraufgaben mit. Das darf nur treffen, wofür sich die Person entschieden hat (base['descendants'])
    # und was sie selbst löschen dürfte – und nur in dem Stand, in dem sie es vor sich hatte.
    def apply_delete(change)
      id, base = change.values_at('id', 'base')
      raise Invalid unless id.is_a?(Integer) && base.is_a?(Hash) && SeenCheck.usable?(base)

      deleted = @tree_lock.hold(id) do
        issue = @scope.issues.find_by(id: id) or next({ status: 'gone' })
        # Was die Person nicht sehen darf, nennt keine Antwort – auch dann nicht, wenn der Auftrag die Nummer nennt.
        descendants = issue.descendants.to_a
        visible = descendants.any? ? Issue.visible(@user).where(id: descendants.map(&:id)).ids.to_set : Set.new
        outcome = base.key?('seen') ? refuse_or_ask(issue, descendants, visible, base) : ask_or_refuse(issue, descendants, visible, base)
        next outcome if outcome

        destroy(issue, [id, *descendants.map(&:id)])
        { status: 'deleted' }
      end
      deleted || { status: 'gone' }
    end

    # Erst die Absage, dann die Frage: Was das Löschen in jedem Fall verbietet, kommt vor der Frage, wer etwas geändert hat.
    # Ein Konflikt fragt „trotzdem löschen?“, und die Antwort „ja“ würde danach doch abgelehnt.
    # → das Ergebnis, das statt des Löschens zurückgeht; nil, wenn nichts dagegen spricht
    def refuse_or_ask(issue, descendants, visible, base)
      refuse_ticket(issue)
      raise Reject, message(:hidden_descendants) if visible.size < descendants.size

      known = descendants.select { |descendant| base['descendants'].include?(descendant.id) }
      refuse_descendants(issue, known)
      check = SeenCheck.new(@user, issue, descendants, base, @delete_stamps)
      itself = check.changed?(issue)
      changed = known.select { |descendant| check.changed?(descendant) }.map(&:id)
      return conflict_about(issue, itself, changed, check) if itself || check.unseen.any? || changed.any? || check.pulled_out_by_other?

      # Eine Unteraufgabe, die nach dem Willen der Person vorher wegzieht, hängt noch darunter: Ihr Umzug ist strittig
      # oder abgelehnt. Das Löschen wartet darauf; entschieden wird dort.
      { status: 'skipped', reason: 'child_stays', ids: top_ids(descendants, check.staying) } if check.staying.any?
    end

    # Für Aufträge älterer Bündel, die den gesehenen Stand nicht je Ticket nennen (SeenCheck), bleibt die Reihenfolge von
    # früher: Nach einer Absage nehmen sie den neuen Stand als den gesehenen, und das nächste Speichern löschte, was jemand
    # inzwischen geändert hat. Darum erfahren sie zuerst vom Konflikt.
    def ask_or_refuse(issue, descendants, visible, base)
      refuse_ticket(issue)
      check = SeenCheck.new(@user, issue, descendants, base, @delete_stamps)
      known = descendants.select { |descendant| base['descendants'].include?(descendant.id) }
      changed = known.select { |descendant| check.changed?(descendant) }
      conflict =
        if check.changed?(issue) then { status: 'conflict', reason: 'changed' }
        elsif check.unseen.any? || visible.size < descendants.size then { status: 'conflict', reason: 'descendants' }
        elsif changed.any? then { status: 'conflict', reason: 'descendant_changed', ids: changed.map(&:id).sort }
        end
      return refuse_descendants(issue, known) unless conflict
      raise Reject, message(:outdated_page) if conflict[:reason] != 'descendants' && check.outdated? && check.only_own?

      conflict
    end

    def refuse_ticket(issue)
      raise Reject, message(:not_allowed_delete) unless issue.deletable?(@user)
    end

    def refuse_descendants(issue, known)
      blocked = known.reject { |descendant| descendant.deletable?(@user) }
      raise Reject.new(*blocked.map { |d| message(:not_allowed_delete_descendant, id: d.id) }) if blocked.any?
      raise Reject, message(:has_time_entries) if TimeEntry.where(issue_id: [issue.id] + known.map(&:id)).exists?
    end

    # Der Konflikt nennt alles auf einmal: das Ticket selbst (itself), Unteraufgaben, über deren Löschen niemand entschieden
    # hat (unseen), geänderte (changed) und solche, die nicht mehr darunter hängen (gone). Dazu kommen die Zeilen und die
    # Verlaufsmarke: Ein „trotzdem“ der Person gilt für das, was hier steht, in genau diesem Stand – was sich danach ändert,
    # wird wieder ein Konflikt; ändert sich nichts, ist es mit dieser einen Antwort entschieden. Und lädt die Karte eine
    # Unteraufgabe nicht (über der Ladegrenze: erledigte), kann sie der Person nur so zeigen, worum es geht.
    def conflict_about(issue, itself, changed, check)
      mark = Journal.maximum(:id).to_i
      unseen = check.unseen.sort
      reason = if itself then 'changed'
               elsif unseen.any? then 'descendants'
               else changed.any? ? 'descendant_changed' : 'gone'
               end
      rows = TreeBuilder.new(@project, @user).rows_of([*(issue.id if itself), *unseen, *changed])
      { status: 'conflict', reason: reason, itself: itself, unseen: unseen, changed: changed.sort, gone: check.gone.sort, issues: rows, mark: mark }
    end

    # Von diesen Unteraufgaben die, deren Oberticket nicht selbst dazugehört.
    def top_ids(descendants, ids)
      descendants.select { |item| ids.include?(item.id) && ids.exclude?(item.parent_id) }.map(&:id).sort
    end

    # Redmine löscht mit einem Ticket auch die Zeit, die darauf gebucht ist – und buchen kann jemand, ohne dass die Sperre
    # ihn aufhält: Eine Buchung fasst das Ticket nicht an. Kam seit der Prüfung eine dazu, wird das Löschen zurückgenommen:
    # wenn Redmine dabei eine gelöscht hat, und wenn danach eine übrig ist.
    def destroy(issue, ids)
      booked = false
      thread = Thread.current
      statement = /\A\s*DELETE FROM\s+\W?#{TimeEntry.table_name}\b/i
      watch = ->(*, payload) { booked ||= Thread.current == thread && payload[:sql].match?(statement) }
      done = ActiveSupport::Notifications.subscribed(watch, 'sql.active_record') { issue.destroy }
      raise Reject.new(*(issue.errors.full_messages.presence || [message(:internal)])) unless done
      raise Reject, message(:has_time_entries) if booked || TimeEntry.where(issue_id: ids).lock.pick(:id)
    end

    # --- Gemeinsames ---

    # Setzt die Felder über Redmines eigene Prüfung, ruft dieselben Hooks wie
    # IssuesController und speichert. Lehnt Redmine ein Feld still ab (Recht,
    # Workflow, abgeleiteter Wert), wird nichts gespeichert.
    def save_with_hooks(issue, fields, kind)
      params = issue_params(fields)
      issue.send(:safe_attributes=, params, @user)
      refused = fields.keys.reject { |field| accepted?(issue, field, fields[field]) }
      # Ein neues Ticket bringt manchmal Werte für Felder mit, die es nach einem
      # Tracker- oder Projektwechsel in der Karte nicht mehr hat. Sie entfallen,
      # wie in Redmines Formular, statt das Anlegen aufzuhalten.
      refused.reject! { |field| lacks_custom_field?(issue, field) } if kind == :new
      raise Reject.new(*refused.map { |field| message(:field_not_allowed, field: field_name(field, issue)) }) if refused.any?

      context = { params: hook_params(issue, params), issue: issue, project: issue.project }
      context.merge!(time_entry: nil, journal: issue.current_journal) if kind == :edit
      hook(:"controller_issues_#{kind}_before_save", context)
      raise Reject.new(*issue.errors.full_messages) unless issue.save

      hook(:"controller_issues_#{kind}_after_save", context)
    end

    # Felder in der Form, die Redmines Ticket-Formular schickt:
    # benutzerdefinierte unter custom_field_values, nach Nummer.
    def issue_params(fields)
      custom, core = fields.partition { |field, _| IssueFields.custom?(field) }
      params = core.to_h do |field, value|
        [field == 'parent_id' ? 'parent_issue_id' : field, value.nil? ? '' : value]
      end
      if custom.any?
        params['custom_field_values'] = custom.to_h { |field, value| [IssueFields.custom_id(field).to_s, value.nil? ? '' : value] }
      end
      params
    end

    def accepted?(issue, field, value)
      return issue.parent_issue_id == value if field == 'parent_id'
      return IssueFields.read_custom(issue, custom_field(field)) == value if IssueFields.custom?(field)

      IssueFields.read(issue, field) == value
    end

    # Name des Feldes für eine Meldung. Ein benutzerdefiniertes Feld, das die
    # Person nicht sehen darf, wird nur mit seiner Nummer genannt.
    def field_name(field, issue = nil)
      return Issue.human_attribute_name(field == 'parent_id' ? 'parent_issue_id' : field) unless IssueFields.custom?(field)

      custom = custom_field(field)
      custom.visible_by?(issue&.project, @user) ? custom.name : "##{custom.id}"
    end

    def known_fields?(names)
      names.all? { |name| FIELDS.include?(name) || IssueFields.custom?(name) }
    end

    # Das Ticket-Feld zu cf_<Nummer>; gibt es keines, ist die Änderung fehlerhaft.
    def custom_field(name)
      @custom_fields ||= {}
      id = IssueFields.custom_id(name)
      @custom_fields.fetch(id) { @custom_fields[id] = IssueCustomField.find_by(id: id) } or raise Invalid
    end

    def hook_params(issue, params)
      ActionController::Parameters.new(project_id: issue.project&.identifier, id: issue.id, issue: params)
    end

    def hook(name, context)
      @controller&.call_hook(name, context)
    end

    def normalized(attrs)
      attrs.to_h do |field, value|
        next [field, IssueFields.normalize(field, value)] unless IssueFields.custom?(field)

        [field, IssueFields.normalize_custom(value, multiple: custom_field(field).multiple?)]
      end
    rescue ArgumentError
      raise Invalid
    end

    # Nummer des gewünschten Obertickets: nil, eine Ticketnummer oder der
    # Schlüssel eines Tickets, das dieser Stapel angelegt hat.
    def parent_id_for(value)
      return value if value.nil? || value.is_a?(Integer)
      raise Invalid unless value.is_a?(String) && value.match?(NEW_KEY)
      return @created[value] if @created.key?(value)
      raise Skip if @failed_keys.include?(value)

      raise Invalid
    end

    def find_parent(value)
      @scope.issues.find_by(id: parent_id_for(value)) or raise Reject, message(:parent_not_found)
    end

    def invalid
      rejected(:invalid_change)
    end

    def rejected(name)
      { status: 'rejected', errors: [message(name)] }
    end

    def message(name, **options)
      I18n.t("atto_wbs.errors.#{name}", **options)
    end
  end
end
