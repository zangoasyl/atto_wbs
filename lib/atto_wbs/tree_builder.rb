# frozen_string_literal: true

module AttoWbs
  # Stellt die Daten einer Karte zusammen: das Projekt mit seinen sichtbaren
  # Unterprojekten, deren sichtbare Tickets und die Auswahllisten dazu.
  # Die Zahl der Datenbankabfragen hängt nicht von der Zahl der Tickets ab.
  class TreeBuilder
    DEFAULT_MAX_ISSUES = 2000
    # Liegt die letzte Bearbeitung einer Notiz länger zurück, sagt ihr Zeitpunkt sicher, ob sie seither bearbeitet wurde.
    NOTE_REST = 1.day

    ISSUE_COLUMNS = %w[
      id project_id parent_id subject tracker_id status_id priority_id assigned_to_id
      fixed_version_id author_id start_date due_date estimated_hours done_ratio updated_on
    ].freeze

    # Kurzname in den Kartendaten => Redmines Recht. Die Oberfläche sperrt
    # damit, was der Server ohnehin ablehnen würde.
    PERMISSIONS = {
      add: :add_issues, edit: :edit_issues, edit_own: :edit_own_issues,
      delete: :delete_issues, subtasks: :manage_subtasks, notes: :add_issue_notes
    }.freeze

    # Rechte, die Redmine je Rolle auf einzelne Tracker beschränken kann.
    TRACKER_LIMITED = %i[edit edit_own delete notes].freeze

    def initialize(project, user = User.current)
      @project = project
      @user = user
      @scope = MapScope.new(project, user)
    end

    def call
      # Die Verlaufsmarke dieses Stands: die höchste Nummer eines Verlaufseintrags, gelesen VOR den Tickets. Was
      # danach im Verlauf entsteht, liegt darüber. SeenCheck braucht sie beim Löschen für Tickets, deren eigene Marke
      # (journal, siehe seen_state) die Karte nicht führt: Obertickets und Vorgänger. Ein Eintrag, der zwischen Marke
      # und Tickets entsteht, liegt darüber und steht schon im Stand: höchstens ein unnötiger Konflikt.
      journal_mark = Journal.maximum(:id).to_i
      # Ebenso die höchste Ticketnummer: Was von diesem Stand aus angelegt wird, trägt eine höhere (siehe made_since).
      issue_mark = Issue.maximum(:id).to_i
      projects = load_projects
      statuses = IssueStatus.sorted.pluck(:id, :name, :is_closed, :position)
      closed_ids = statuses.select { |row| row[2] }.to_set(&:first)
      rows, closed_excluded, truncated = load_issue_rows
      issues = issues_from(rows, closed_ids)
      add_spent_hours(issues)
      add_blockers(issues)

      {
        # Die Fassung des Servers: Der Browser vergleicht sie mit der seines Bündels.
        version: VERSION,
        root: "p#{@project.id}",
        today: @user.today.to_s,
        # Die Zeit des Servers, als dieser Stand entstand (UTC auf Sekunden). Die Rahmen nennen im selben
        # Format, wann sie zuletzt gespeichert wurden (at). Bündel bis 1.1.2 erkennen daran die eigenen
        # Rahmen; neuere nehmen dafür layout.frame_mark.
        now: Time.current.utc.iso8601,
        journal_mark: journal_mark,
        issue_mark: issue_mark,
        zone: zone_hash,
        # group_ids: Der Filter „ich“ trifft wie in Redmine auch, was einer Gruppe der Person zugewiesen ist.
        user: { id: @user.id, name: @user.name, group_ids: @user.logged? ? @user.group_ids.sort : [] },
        projects: projects,
        issues: issues,
        trackers: load_trackers(issues),
        statuses: statuses.to_h { |id, name, closed, pos| [id.to_s, { name: name, closed: closed, position: pos }] },
        priorities: IssuePriority.order(:position).pluck(:id, :name, :position)
                                 .to_h { |id, name, pos| [id.to_s, { name: name, position: pos }] },
        users: load_users(issues),
        versions: load_versions(issues),
        custom_fields: load_custom_fields,
        warnings: WarningRules.current,
        queries: QueryFilter.new(@project, @user).list,
        closed_excluded: closed_excluded,
        truncated: truncated,
        omitted_parents: closed_excluded ? omitted_parents(issues, closed_ids) : {},
        layout: load_layout(issues)
      }
    end

    # Einzelne Tickets, soweit die Person sie sehen darf, in der Form von issues[] – auch solche, die die Karte nicht lädt.
    # Die Karte bekommt sie, wenn ein Löschen Unteraufgaben träfe, die sie nicht kennt (ChangeApplier).
    def rows_of(ids)
      closed_ids = IssueStatus.where(is_closed: true).pluck(:id).to_set
      issues_from(pluck_rows(Issue.visible(@user).where(id: ids)), closed_ids)
    end

    # Was diese Personen angelegt haben, seit ein Stand diese Marke nannte (issue_mark) – soweit @user es sehen darf und
    # gleich, ob die Karte es lädt. Daran erkennt sie nach einem abgebrochenen Speichern ein neues Ticket auch dann
    # wieder, wenn es inzwischen erledigt ist und über der Ladegrenze fehlt. Höchstens limit, die ältesten zuerst:
    # Was das Speichern anlegte, kam gleich danach.
    def made_since(mark, author_ids, limit:)
      rows_of(Issue.where('id > ?', mark).where(author_id: author_ids).order(:id).limit(limit).ids)
    end

    # Zu diesen Einträgen im Verlauf: [[Ticketnummer, Nummer, Prüfwert der Notiz]]. Am Prüfwert zeigt sich, ob jemand die Notiz
    # seither geändert hat. Es gibt ihn in zwei Formen (form), und keine gleicht je der anderen:
    #   :time  aus dem Zeitpunkt der letzten Bearbeitung – ohne den Text zu lesen: Tausende lange Notizen holt die Datenbank
    #          sonst vom Datenträger. Er taugt nur, wenn die Bearbeitung schon eine Weile her ist (NOTE_REST): Die Zeit ist je
    #          nach Datenbank nur sekundengenau, die Uhren mehrerer Server gehen verschieden, und am Ende der Sommerzeit gibt
    #          es eine Stunde zweimal.
    #   :text  aus dem Text; die Prüfsumme bildet die Datenbank, wenn sie es kann
    # Der Text selbst geht nicht hinaus, auch nicht zu erraten (private Notizen): Der Schlüssel dieses Redmine geht mit ein.
    def self.note_prints(journals, form)
      key = Rails.application.secret_key_base
      journals.order(:id).pluck(:journalized_id, :id, :private_notes, form == :time ? :updated_on : note_digest).map do |issue_id, id, hidden, value|
        # Verglichen wird, was in der Datenbank steht (siehe SeenCheck#same_time?).
        value = (ActiveRecord.default_timezone == :utc ? value.getutc : value.getlocal).strftime('%F %T.%6N') if value.is_a?(Time)
        [issue_id, id, OpenSSL::HMAC.hexdigest('SHA256', key, "atto_wbs #{form} #{id} #{hidden} #{value}").first(16)]
      end
    end

    def self.note_digest
      notes = "#{Journal.table_name}.notes"
      case Journal.connection.adapter_name
      when /postg/i then Arel.sql("encode(sha256(convert_to(#{notes}, 'UTF8')), 'hex')")
      when /mysql|trilogy/i then Arel.sql("SHA2(#{notes}, 256)")
      else :notes
      end
    end
    private_class_method :note_digest

    private

    # Die Zeitzone, in der today gilt: ihr IANA-Name, wenn die Person eine gewählt hat, und ihr
    # heutiger Abstand zu UTC in Sekunden (ohne Wahl: der des Servers, wie bei User#today).
    def zone_hash
      zone = @user.time_zone
      { name: zone&.tzinfo&.name, utc_offset: (zone ? zone.now : Time.now).utc_offset }
    end

    # parent_id zeigt auf den nächsten Vorfahren, der in der Karte liegt.
    def load_projects
      parent_of = @project.descendants.pluck(:id, :parent_id).to_h
      in_map = @scope.project_ids.to_set

      @scope.projects.map do |project|
        next project_hash(project, nil) if project.id == @project.id

        parent = parent_of[project.id]
        parent = parent_of[parent] until parent.nil? || in_map.include?(parent)
        project_hash(project, parent || @project.id)
      end
    end

    def project_hash(project, parent_id)
      { id: project.id, name: project.name, identifier: project.identifier,
        parent_id: parent_id, closed: project.closed?,
        perms: PERMISSIONS.transform_values { |permission| @user.allowed_to?(permission, project) },
        limits: tracker_limits(project),
        trackers: Issue.allowed_target_trackers(project, @user).pluck(:id) }
    end

    # Je beschränktem Recht die Tracker, für die es gilt. Entspricht
    # Issue#user_tracker_permission?; fehlt ein Recht hier, gilt es für alle
    # Tracker (oder gar nicht, siehe perms).
    def tracker_limits(project)
      return {} if @user.admin?

      roles = @user.roles_for_project(project)
      TRACKER_LIMITED.each_with_object({}) do |name, limits|
        permission = PERMISSIONS[name]
        granting = roles.select { |role| role.allowed_to?(permission, @user.oauth_scope) }
        next if granting.empty? || granting.any? { |role| role.permissions_all_trackers?(permission) }

        limits[name] = granting.flat_map { |role| role.permissions_tracker_ids(permission) }.uniq.sort
      end
    end

    # Tracker, die in einem Projekt der Karte eingeschaltet sind oder an einem
    # geladenen Ticket hängen.
    def load_trackers(issues)
      ids = Tracker.joins(:projects).where(projects: { id: @scope.project_ids }).distinct.pluck(:id) +
            issues.map { |issue| issue[:tracker_id] }
      Tracker.sorted.where(id: ids.uniq).pluck(:id, :name).to_h { |id, name| [id.to_s, { name: name }] }
    end

    # Liefert [Zeilen, closed_excluded, truncated]. Über der Ladegrenze
    # entfallen erst die erledigten Tickets, dann wird abgeschnitten.
    def load_issue_rows
      scope = @scope.issues
      max = max_issues
      closed_excluded = truncated = false
      if scope.count > max
        scope = scope.open
        closed_excluded = true
        if scope.count > max
          scope = scope.limit(max)
          truncated = true
        end
      end
      [pluck_rows(scope), closed_excluded, truncated]
    end

    # Ticket und Verlaufsmarke in EINER Abfrage: Beides zeigt denselben Augenblick, auch wenn gerade jemand speichert.
    def pluck_rows(scope)
      columns = [*ISSUE_COLUMNS, 'lock_version'].map { |column| "#{Issue.table_name}.#{column}" }
      scope.reorder("#{Issue.table_name}.id").pluck(*columns, *journal_columns)
    end

    def issues_from(rows, closed_ids)
      issues = rows.map { |row| issue_hash(row, closed_ids).merge(seen_state(row)) }
      add_note_edits(issues.zip(rows).filter_map { |issue, row| issue if row.last.to_i.positive? })
      issues
    end

    # Je Ticket aus seinem Verlauf: die höchste Nummer, die Zahl der Einträge und die der bearbeiteten Notizen.
    def journal_columns
      table = Journal.table_name
      mine = Journal.where(journalized_type: 'Issue').where("#{table}.journalized_id = #{Issue.table_name}.id")
      ["MAX(#{table}.id)", 'COUNT(*)', "COUNT(#{table}.updated_by_id)"].map { |part| Arel.sql("(#{mine.select(part).to_sql})") }
    end

    # Obertickets geladener Tickets, die zur Karte gehören, aber wegen der
    # Ladegrenze fehlen: { 'Nummer' => erledigt? }. Die Karte kennzeichnet sie
    # anders als Obertickets, die wirklich außerhalb der Karte liegen.
    def omitted_parents(issues, closed_ids)
      loaded = issues.to_set { |issue| issue[:id] }
      missing = issues.filter_map { |issue| issue[:parent_id] }.uniq.reject { |id| loaded.include?(id) }
      return {} if missing.empty?

      @scope.issues.where(id: missing).pluck("#{Issue.table_name}.id", "#{Issue.table_name}.status_id")
            .to_h { |id, status_id| [id.to_s, closed_ids.include?(status_id)] }
    end

    def max_issues
      value = (Setting.plugin_atto_wbs || {})['max_issues'].to_i
      value.positive? ? value : DEFAULT_MAX_ISSUES
    end

    def issue_hash(row, closed_ids)
      issue = ISSUE_COLUMNS.zip(row).to_h.symbolize_keys
      issue[:start_date] = issue[:start_date]&.to_s
      issue[:due_date] = issue[:due_date]&.to_s
      issue[:estimated_hours] = issue[:estimated_hours]&.to_f
      issue[:updated_on] = issue[:updated_on]&.utc&.iso8601
      issue[:closed] = closed_ids.include?(issue[:status_id])
      issue
    end

    # Woran SeenCheck beim Löschen erkennt, ob sich das Ticket seit diesem Stand bewegt hat:
    #   lock_version  Redmines Zählung der Fassungen: Jedes Speichern bewegt sie, auch eines ohne Verlaufseintrag
    #   journal       [höchste Nummer, Zahl der Einträge] seines Verlaufs; wurden Notizen bearbeitet, dazu welche und ein
    #                 Prüfwert ihres Texts (siehe add_note_edits)
    def seen_state(row)
      version, mark, count = row.last(4)
      { lock_version: version, journal: [mark.to_i, count.to_i] }
    end

    # Die bearbeiteten Notizen: [[Nummer des Eintrags, Prüfwert]]. Eine Bearbeitung bewegt weder das Ticket noch die Zahl der
    # Einträge. issues: nur die Tickets, an denen es welche gibt – fast nie eines.
    def add_note_edits(issues)
      return if issues.empty?

      by_id = issues.index_by { |issue| issue[:id] }
      edited = Journal.where(journalized_type: 'Issue', journalized_id: by_id.keys).where.not(updated_by_id: nil)
      edit = Journal.arel_table[:updated_on]
      limit = NOTE_REST.ago
      # Erst die Nummern der frischen, dann deren Text: MariaDB liest ihn sonst für alle, noch bevor sie nach der Zeit fragt.
      recent = edited.where(edit.gteq(limit).or(edit.eq(nil))).ids
      prints = TreeBuilder.note_prints(edited.where(edit.lt(limit)), :time)
      prints += TreeBuilder.note_prints(Journal.where(id: recent), :text) if recent.any?
      prints.sort_by(&:second).each { |issue_id, id, print| (by_id[issue_id][:journal][2] ||= []) << [id, print] }
    end

    # Gebuchte Zeit je Ticket, soweit die Person sie sehen darf (Redmines
    # Sichtbarkeit von Zeitbuchungen). nil heißt: Im Projekt des Tickets wird
    # Zeit erfasst, die Person darf sie aber nicht sehen – die Karte zeigt dann
    # keine Zahl statt einer falschen. Projekte ohne Zeiterfassung zählen 0.
    def add_spent_hours(issues)
      table = TimeEntry.table_name
      sums = TimeEntry.visible(@user).where(table => { issue_id: issues.map { |issue| issue[:id] } })
                      .group("#{table}.issue_id").sum("#{table}.hours")
      visible_in = time_projects
      issues.each do |issue|
        issue[:spent_hours] = visible_in.include?(issue[:project_id]) ? sums[issue[:id]].to_f : nil
      end
    end

    # Projekte, deren gebuchte Zeit die Karte zeigt: wo die Person Zeitbuchungen sehen darf – und wo
    # das Modul Zeiterfassung fehlt. Dort zeigt Redmine niemandem gebuchte Zeit; sie steht mit 0 fest,
    # statt jede Summe darüber zu verhindern. (allows_to? fragt nur die Module des Projekts.)
    def time_projects
      @scope.projects.select do |project|
        @user.allowed_to?(:view_time_entries, project) || !project.allows_to?(:view_time_entries)
      end.to_set(&:id)
    end

    # blocked_by: Nummern der offenen, für die Person sichtbaren Tickets, die
    # ein Ticket der Karte blockieren (Beziehung „blockiert“). Der Schlüssel
    # fehlt, wo es keine gibt.
    def add_blockers(issues)
      open_visible = Issue.visible(@user).open.select("#{Issue.table_name}.id")
      pairs = IssueRelation.where(relation_type: IssueRelation::TYPE_BLOCKS,
                                  issue_to_id: issues.map { |issue| issue[:id] },
                                  issue_from_id: open_visible)
                           .pluck(:issue_to_id, :issue_from_id)
      return if pairs.empty?

      blockers = pairs.group_by(&:first).transform_values { |rows| rows.map(&:last).sort }
      issues.each { |issue| issue[:blocked_by] = blockers[issue[:id]] if blockers.key?(issue[:id]) }
    end

    # Die gemeinsame Anordnung der Knoten dieser Karte und ob die Person sie
    # speichern darf. Das Recht gilt im geöffneten Projekt für alle Knoten.
    # Die gemeinsame Anordnung: Plätze, Astfarben und Symbole je Knoten, dazu die Rahmen.
    #
    # frame_mark: die höchste Nummer eines Rahmens, gelesen VOR den Rahmen. Ein Rahmen, der danach entsteht, trägt
    # eine höhere: Sendet jemand einen neuen Rahmen und bekommt keine Antwort, ist seiner der, den er selbst zuletzt
    # gespeichert hat (by) und dessen Nummer über der Marke seines Stands liegt.
    # Wird der höchste Rahmen gelöscht, sinkt die Marke; neue liegen auch dann darüber. Das setzt voraus, dass die
    # Datenbank keine Nummer zweimal vergibt: PostgreSQL (Sequenz), MySQL ab 8.0 und MariaDB ab 10.2.4 tun das nie,
    # auch nicht nach einem Neustart. Ältere (von Redmine 7 nicht unterstützt) zählen nach einem Neustart ab der
    # höchsten vorhandenen Nummer: Wird erst der höchste Rahmen gelöscht und dann neu gestartet, bekommt der nächste
    # dessen Nummer – und läge nicht über der Marke eines Stands von vorher.
    def load_layout(issues)
      ids = issues.map { |issue| issue[:id] }
      frame_mark = AttoWbsFrame.maximum(:id).to_i
      { can_save: @user.allowed_to?(:edit_atto_wbs_layout, @project),
        frame_mark: frame_mark,
        nodes: LayoutStore.new(@scope, @user).read(ids),
        frames: FrameStore.new(@scope, @user).read(ids) }
    end

    def load_users(issues)
      ids = issues.flat_map { |i| [i[:assigned_to_id], i[:author_id]] }.compact.uniq
      Principal.where(id: ids).to_h { |principal| [principal.id.to_s, { name: principal.name }] }
    end

    # Die Ticket-Felder, die die Person sehen darf und die in einem Projekt
    # der Karte gelten: Name und Format, damit die Karte Änderungen an ihnen
    # beschriften kann. Die Werte kommen erst mit den Details.
    def load_custom_fields
      table = CustomField.table_name
      in_map = IssueCustomField.joins(:projects).where(Project.table_name => { id: @scope.project_ids }).select(:id)
      IssueCustomField.visible(@user)
                      .where("#{table}.is_for_all = ? OR #{table}.id IN (?)", true, in_map)
                      .sorted.pluck(:id, :name, :field_format)
                      .to_h { |id, name, format| [id.to_s, { name: name, format: format }] }
    end

    def load_versions(issues)
      ids = issues.filter_map { |i| i[:fixed_version_id] }.uniq
      Version.where(id: ids).pluck(:id, :name, :project_id, :status)
             .to_h { |id, name, project_id, status| [id.to_s, { name: name, project_id: project_id, status: status }] }
    end

    # Die Zeile eines Tickets braucht auch die Auskunft (IssueDetails, state): Sie nennt den Stand eines Tickets,
    # das die Karte nicht lädt, in genau der Form, in der die Karte ihn führte.
    public :issue_hash
  end
end
