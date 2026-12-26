# frozen_string_literal: true

module AttoWbs
  # Was die Karte über einzelne Tickets nicht mitlädt und erst braucht, wenn
  # jemand sie bearbeitet: erlaubte Werte je Feld, gesperrte und Pflichtfelder,
  # Beschreibung, benutzerdefinierte Felder und Verlauf. Alle Auskünfte
  # stammen aus Redmines eigenen Methoden, damit die Karte dasselbe anbietet
  # wie das Ticket-Formular. Die Zahl der Abfragen hängt nur von der Zahl der
  # angefragten Tickets ab (höchstens MAX_ISSUES), nie von der Größe der Karte.
  class IssueDetails
    MAX_ISSUES = 100
    MAX_FRESH = 20
    MAX_JOURNALS = 30

    # Formate, deren Wert sich als Text, Zahl, Datum oder Auswahl eingeben
    # lässt. Andere Felder (Verweis, Datei …) zeigt die Karte nur an.
    EDITABLE_FORMATS = %w[string text int float date bool list enumeration user version].freeze
    CHOICE_FORMATS = %w[list enumeration user version].freeze

    # view: View-Kontext des Controllers für Redmines Textformatierung.
    def initialize(scope, user, view)
      @scope = scope
      @user = user
      @view = view
      @users = {}
      @versions = {}
    end

    # ids: Ticketnummern; fresh: [[Projektnummer, Trackernummer]] für noch
    # nicht gespeicherte Tickets; history: Verlauf mitliefern;
    # state: je Ticket auch seinen Stand mitliefern (siehe state_of).
    # Was die Person nicht sehen darf oder nicht zur Karte gehört, fehlt.
    def call(ids:, fresh: [], history: false, state: false)
      issues = @scope.issues.where(id: ids)
                     .preload(:project, :tracker, :status, :priority, :author, :assigned_to, :fixed_version,
                              custom_values: :custom_field)
      { issues: issues.to_h { |issue| [issue.id.to_s, detail(issue, history: history, state: state)] },
        new: fresh.uniq.filter_map { |pair| fresh_detail(*pair) }.to_h,
        users: @users,
        versions: @versions }
    end

    # Ein Eintrag des Verlaufs, wie ihn auch der Kommentar-Endpunkt liefert.
    def journal_hash(journal)
      { id: journal.id,
        user: journal.user&.name,
        at: journal.created_on.utc.iso8601,
        notes_html: journal.notes.present? ? @view.textilizable(journal, :notes, project: journal.project) : '',
        details: @view.details_to_strings(journal.visible_details(@user), true) }
    end

    private

    def detail(issue, history: false, state: false)
      editable = issue.new_record? || issue.attributes_editable?(@user)
      fields = issue.visible_custom_field_values(@user)
      visible = fields.to_set { |value| value.custom_field_id.to_s }
      readonly = issue.read_only_attribute_names(@user)
      required = issue.required_attribute_names(@user) +
                 fields.select { |value| value.custom_field.is_required? }.map { |value| value.custom_field_id.to_s }

      result = {
        updated_on: issue.updated_on&.utc&.iso8601,
        editable: editable,
        can_comment: !issue.new_record? && issue.notes_addable?(@user),
        description: issue.description.to_s.gsub("\r\n", "\n"),
        description_html: description_html(issue),
        choices: choices(issue),
        readonly: field_names(readonly, visible),
        required: field_names(required, visible),
        derived: derived(issue),
        hidden: issue.disabled_core_fields & IssueFields::SIMPLE,
        custom_fields: fields.map { |value| custom_field(issue, value, editable && readonly.exclude?(value.custom_field_id.to_s)) }
      }
      result.merge!(journals(issue)) if history && !issue.new_record?
      result[:state] = state_of(issue) if state && !issue.new_record?
      result
    end

    # Der Stand des Tickets, wie ihn die Karte in issues[] führt (TreeBuilder#issue_hash: dieselben Felder in
    # derselben Form; ohne gebuchte Zeit und Blocker, die nicht am Ticket allein hängen). Die Karte fragt ihn für
    # ein geändertes Ticket, das ihr geladener Stand nicht führt (über der Ladegrenze: ein erledigtes), und misst
    # daran mit demselben Maß wie am Stand, ob ihre Änderung angekommen ist.
    def state_of(issue)
      @rows ||= TreeBuilder.new(@scope.root, @user)
      @closed_ids ||= IssueStatus.where(is_closed: true).pluck(:id).to_set
      @rows.issue_hash(issue.attributes.values_at(*TreeBuilder::ISSUE_COLUMNS), @closed_ids)
    end

    # Auskunft für ein Ticket, das es noch nicht gibt: wie Redmines Formular
    # „Neues Ticket“ für dieses Projekt und diesen Tracker.
    def fresh_detail(project_id, tracker_id)
      project = @scope.project(project_id)
      return nil unless project && @user.allowed_to?(:add_issues, project)

      tracker = Issue.allowed_target_trackers(project, @user).find_by(id: tracker_id) or return nil
      issue = Issue.new
      issue.project = project
      issue.author = @user
      issue.tracker = tracker
      ["#{project_id}:#{tracker_id}", detail(issue)]
    end

    def description_html(issue)
      return '' if issue.description.blank?

      # project: Wiki- und Versions-Links eines Tickets aus einem Unterprojekt führen in dessen Projekt,
      # nicht in das geöffnete (das Redmine sonst nähme).
      @view.textilizable(issue, :description, project: issue.project, attachments: issue.new_record? ? [] : issue.attachments)
    end

    # Erlaubte Werte je Auswahlfeld. Der aktuelle Wert steht immer dabei,
    # auch wenn er nicht mehr wählbar wäre (gesperrte Person, geschlossene
    # Version, inaktive Priorität).
    def choices(issue)
      { tracker_id: with_current(issue.allowed_target_trackers(@user).map(&:id), issue.tracker_id),
        status_id: with_current(issue.new_statuses_allowed_to(@user).map(&:id), issue.status_id),
        priority_id: with_current(priority_ids, issue.priority_id),
        assigned_to_id: with_current(assignable(issue), issue.assigned_to_id),
        fixed_version_id: with_current(versions(issue), issue.fixed_version_id) }
    end

    def with_current(ids, current)
      current.nil? || ids.include?(current) ? ids : ids + [current]
    end

    def priority_ids
      @priority_ids ||= IssuePriority.active.pluck(:id)
    end

    def assignable(issue)
      issue.assignable_users.each { |principal| @users[principal.id.to_s] ||= { name: principal.name } }
      remember_current(issue.assigned_to, @users) { |principal| { name: principal.name } }
      issue.assignable_users.map(&:id)
    end

    def versions(issue)
      list = issue.assignable_versions
      list.each { |version| @versions[version.id.to_s] ||= version_hash(version) }
      remember_current(issue.fixed_version, @versions) { |version| version_hash(version) }
      list.map(&:id)
    end

    def remember_current(record, store)
      store[record.id.to_s] ||= yield(record) if record
    end

    def version_hash(version)
      { name: version.name, project_id: version.project_id, status: version.status }
    end

    # Namen wie in den Kartendaten: Kernfelder beim Namen, benutzerdefinierte
    # Felder als cf_<Nummer> – aber nur die, die die Person sehen darf.
    def field_names(names, visible)
      names.uniq.filter_map do |name|
        if name.match?(/\A\d+\z/)
          "cf_#{name}" if visible.include?(name)
        elsif IssueFields::SIMPLE.include?(name)
          name
        end
      end
    end

    # Felder, die Redmine aus den Unteraufgaben oder dem Status berechnet.
    def derived(issue)
      list = []
      list.push('start_date', 'due_date') if issue.dates_derived?
      list << 'priority_id' if issue.priority_derived?
      list << 'done_ratio' if issue.done_ratio_derived? || !Issue.use_field_for_done_ratio?
      list
    end

    def custom_field(issue, value, editable)
      field = value.custom_field
      { id: field.id,
        name: field.name,
        format: field.field_format,
        multiple: field.multiple?,
        value: field_value(field, value.value),
        text: field_text(field, value.value),
        choices: field_choices(field, issue, value.value),
        editable: editable && EDITABLE_FORMATS.include?(field.field_format) }
    end

    def field_value(field, value)
      return Array(value).map(&:to_s).reject(&:blank?) if field.multiple?

      value.to_s.presence&.gsub("\r\n", "\n")
    end

    # Der Wert, wie Redmine ihn anzeigt (Name statt Nummer, Datum in Landesform).
    def field_text(field, value)
      Array(value).reject(&:blank?).map { |single| @view.format_value(single, field).to_s }.join(', ')
    end

    # Auswahl eines Listenfeldes als [{ value, label }]; Platzhalter wie
    # „<< ich >>“ fallen weg, weil der Eintrag der Person selbst folgt.
    # Der aktuelle Wert steht immer dabei, auch wenn das Feld ihn nicht mehr
    # anbietet (gestrichener Listenwert, gesperrte Person, geschlossene Version).
    def field_choices(field, issue, current)
      return nil unless CHOICE_FORMATS.include?(field.field_format)

      labels = {}
      field.possible_values_options(issue).each do |option|
        label, value = option.is_a?(Array) ? option : [option, option]
        labels[value.to_s] = label.to_s
      end
      Array(current).map(&:to_s).reject(&:blank?).each do |value|
        labels[value] ||= @view.format_value(value, field).to_s.presence || value
      end
      labels.map { |value, label| { value: value, label: label } }
    end

    # Die neuesten Einträge des Verlaufs, neueste zuerst.
    def journals(issue)
      all = issue.visible_journals_with_index(@user)
      shown = all.last(MAX_JOURNALS).reverse
      { journals: shown.map { |journal| journal_hash(journal) }, journals_more: all.size - shown.size }
    end
  end
end
