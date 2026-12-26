# frozen_string_literal: true

require File.expand_path('../test_helper', __dir__)

# Fixtures: Projekt 1 (öffentlich) mit Unterprojekten 3, 4 (öffentlich),
# 5 (privat) und darunter 6 (öffentlich). jsmith (2) ist Mitglied in 1 und 5,
# dlopper (3) nur in 1.
class AttoWbsTreeBuilderTest < ActiveSupport::TestCase
  def setup
    [1, 3, 4, 5, 6].each { |id| Project.find(id).enable_module!(:issue_tracking) }
    @project = Project.find(1)
    @admin = User.find(1)
    @dlopper = User.find(3)
  end

  def build(user = @admin)
    AttoWbs::TreeBuilder.new(@project, user).call
  end

  def project_ids(data)
    data[:projects].map { |p| p[:id] }
  end

  def issue_ids(data)
    data[:issues].map { |i| i[:id] }
  end

  def test_includes_root_and_visible_subprojects
    data = build
    assert_equal 'p1', data[:root]
    assert_equal [1, 3, 4, 5, 6], project_ids(data).sort
    root = data[:projects].find { |p| p[:id] == 1 }
    assert_nil root[:parent_id]
    assert_equal 'eCookbook', root[:name]
    assert_equal 'ecookbook', root[:identifier]
    assert_equal false, root[:closed]
    assert_equal 5, data[:projects].find { |p| p[:id] == 6 }[:parent_id]
  end

  # Die Verlaufsmarke des Stands: Was danach im Verlauf eines Tickets entsteht, trägt eine höhere Nummer –
  # daran erkennt ChangeApplier beim Löschen, wer ein Ticket seit diesem Stand geändert hat.
  def test_journal_mark_is_the_highest_journal_id
    assert_equal Journal.maximum(:id), build[:journal_mark]
    issue = Issue.find(1)
    issue.init_journal(@dlopper, 'Ein Kommentar')
    issue.save!
    assert_equal issue.current_journal.id, build[:journal_mark]
    Journal.delete_all
    assert_equal 0, build[:journal_mark]
  end

  # Erst die Marke, dann die Tickets: Ein Eintrag, der dazwischen entsteht, liegt über der Marke und gibt
  # höchstens einen unnötigen Konflikt. Andersherum bliebe eine Änderung unbemerkt, die die Karte nicht zeigt.
  def test_journal_mark_is_read_before_the_issues
    queries = []
    callback = ->(*, payload) { queries << payload[:sql] unless payload[:name] == 'SCHEMA' }
    ActiveSupport::Notifications.subscribed(callback, 'sql.active_record') { build }
    mark = queries.index { |sql| sql =~ /MAX\(.*journals.*id.*\)/i }
    issues = queries.index { |sql| sql =~ /FROM .?issues.? /i }
    assert mark, 'Die Marke wurde nicht gelesen'
    assert issues, 'Die Tickets wurden nicht gelesen'
    assert_operator mark, :<, issues
  end

  # Die Verlaufsmarke je Ticket: Sie sagt SeenCheck beim Löschen, was im Verlauf DIESES Tickets schon stand.
  def test_each_issue_carries_its_own_journal_mark
    rows = -> { build[:issues].index_by { |row| row[:id] } }
    Journal.delete_all
    assert_equal [[0, 0]], rows.call.values.map { |row| row[:journal] }.uniq
    first = Issue.find(1)
    2.times { |n| Issue.find(1).tap { |issue| issue.init_journal(@dlopper, "Kommentar #{n}") }.save! }
    second = Issue.find(2)
    second.init_journal(@dlopper, 'Ein Kommentar')
    second.save!
    now = rows.call
    assert_equal [first.journals.maximum(:id), 2], now[1][:journal]
    assert_equal [Journal.maximum(:id), 1], now[2][:journal]
    assert_equal [0, 0], now[3][:journal]
    # Die Fassung zählt jedes Speichern, auch eines ohne Verlaufseintrag.
    third = Issue.find(3)
    third.update!(subject: 'Ohne Eintrag')
    assert_equal [now[3][:lock_version] + 1, [0, 0]], rows.call[3].values_at(:lock_version, :journal)
  end

  # Eine bearbeitete Notiz bewegt weder Stempel noch Marke: Die Zeile nennt, welche bearbeitet wurden, je mit einem Prüfwert.
  def test_edited_notes_are_part_of_the_row
    first, second = Journal.where(journalized_type: 'Issue', journalized_id: 1).order(:id).to_a
    row = -> { build[:issues].find { |item| item[:id] == 1 }[:journal] }
    Journal.update_all(updated_by_id: nil)
    assert_equal [second.id, 2], row.call
    second.update_columns(updated_by_id: 3, updated_on: Time.current)
    id, print = row.call.last.sole
    assert_equal second.id, id
    assert_match(/\A\h{16}\z/, print)
    assert_equal [[id, print]], row.call.last # derselbe Text, derselbe Prüfwert
    second.update_columns(notes: 'Ein anderer Text')
    assert_not_equal print, row.call.last.sole.last
    # Ist die Bearbeitung eine Weile her, sagt ihr Zeitpunkt dasselbe – und der Text wird nicht mehr gelesen.
    second.update_columns(updated_on: 2.days.ago)
    print = row.call.last.sole.last
    second.update_columns(updated_on: 3.days.ago)
    assert_not_equal print, row.call.last.sole.last
    read = []
    note = ->(*, payload) { read << payload[:sql] if payload[:sql].match?(/journals.*notes/i) && !payload[:sql].include?('COUNT') }
    assert_equal 0, Journal.where('updated_on >= ?', 1.day.ago).where.not(updated_by_id: nil).count
    ActiveSupport::Notifications.subscribed(note, 'sql.active_record') { row.call }
    assert(read.grep(/updated_on.*</).any?)
    assert_empty read.grep(/sha/i)
    second.update_columns(updated_on: Time.current)
    # Zwei gleiche Notizen verraten nicht, dass sie gleich sind.
    first.update_columns(updated_by_id: 3, notes: 'Ein anderer Text', updated_on: Time.current)
    prints = row.call.last
    assert_equal [first.id, second.id], prints.map(&:first)
    assert_equal 2, prints.map(&:last).uniq.size
  end

  # Einzelne Zeilen in derselben Form, auch für Tickets, die die Karte nicht lädt – nie für unsichtbare.
  def test_rows_of_single_issues
    rows = build[:issues].index_by { |row| row[:id] }
    Issue.where(id: 2).update_all(is_private: true, author_id: 1, assigned_to_id: nil)
    found = AttoWbs::TreeBuilder.new(@project, @dlopper).rows_of([8, 1, 2])
    assert_equal [1, 8], found.map { |row| row[:id] }
    assert_equal rows[8].except(:spent_hours, :blocked_by), found.last
  end

  # Ticket und Marke müssen denselben Augenblick zeigen, auch während jemand speichert: eine einzige Abfrage.
  def test_issues_and_their_journal_marks_come_from_one_query
    queries = []
    callback = ->(*, payload) { queries << payload[:sql] unless payload[:name] == 'SCHEMA' }
    ActiveSupport::Notifications.subscribed(callback, 'sql.active_record') { build }
    rows = queries.select { |sql| sql.include?('lock_version') }
    assert_equal 1, rows.size
    assert_match(/MAX\(.*journals.*COUNT\(\*\)/im, rows.first)
  end

  def test_root_comes_first
    assert_equal 1, build[:projects].first[:id]
  end

  def test_excludes_projects_without_issue_permission
    data = build(@dlopper)
    assert_not_includes project_ids(data), 5
    assert_empty(data[:issues].select { |i| i[:project_id] == 5 })
  end

  def test_excludes_subproject_without_issue_tracking
    Project.find(4).disable_module!(:issue_tracking)
    assert_not_includes project_ids(build), 4
  end

  def test_excludes_archived_subproject
    Project.find(4).update_column(:status, Project::STATUS_ARCHIVED)
    assert_not_includes project_ids(build), 4
  end

  def test_subproject_under_hidden_parent_attaches_to_nearest_visible_ancestor
    data = build(@dlopper)
    assert_includes project_ids(data), 6
    assert_equal 1, data[:projects].find { |p| p[:id] == 6 }[:parent_id]
  end

  def test_marks_closed_project
    Project.find(3).update_column(:status, Project::STATUS_CLOSED)
    assert_equal true, build[:projects].find { |p| p[:id] == 3 }[:closed]
  end

  def test_excludes_private_issue_of_other_user
    assert_includes issue_ids(build), 14
    assert_not_includes issue_ids(build(@dlopper)), 14
  end

  def test_issue_fields
    issue = Issue.find(1)
    edits = AttoWbs::TreeBuilder.note_prints(issue.journals.where.not(updated_by_id: nil), :time) # eine Notiz ist in den Fixtures bearbeitet
    row = build[:issues].find { |i| i[:id] == 1 }
    expected = {
      id: 1, project_id: 1, parent_id: nil, subject: 'Cannot print recipes', tracker_id: 1, status_id: 1,
      priority_id: 4, assigned_to_id: nil, fixed_version_id: nil, author_id: 2,
      start_date: issue.start_date.to_s, due_date: issue.due_date.to_s, estimated_hours: 200.0,
      done_ratio: issue.done_ratio, closed: false, updated_on: issue.updated_on.utc.iso8601,
      spent_hours: issue.time_entries.sum(:hours).to_f,
      lock_version: issue.lock_version, journal: [issue.journals.maximum(:id), issue.journals.count, edits.map { |_, id, print| [id, print] }]
    }
    assert_equal expected, row
    assert_match(/\A\d{4}-\d\d-\d\d\z/, row[:start_date])
  end

  def test_closed_flag_follows_status
    closed = build[:issues].find { |i| i[:id] == 8 }
    assert_equal true, closed[:closed]
    assert Issue.find(8).closed?
  end

  def test_issues_are_sorted_by_id
    ids = issue_ids(build)
    assert_equal ids.sort, ids
  end

  def test_keeps_parent_id_outside_map
    with_settings cross_project_subtasks: 'system' do
      child = Issue.generate!(project_id: 1, parent_issue_id: 4) # Ticket 4 liegt im fremden Projekt 2
      row = build[:issues].find { |i| i[:id] == child.id }
      assert_equal 4, row[:parent_id]
      assert_not_includes issue_ids(build), 4
    end
  end

  def test_lookups_cover_all_referenced_ids
    Issue.find(1).update_columns(assigned_to_id: 3, fixed_version_id: 2)
    data = build
    { tracker_id: :trackers, status_id: :statuses, priority_id: :priorities,
      assigned_to_id: :users, author_id: :users, fixed_version_id: :versions }.each do |field, list|
      data[:issues].filter_map { |i| i[field] }.uniq.each do |id|
        assert data[list].key?(id.to_s), "#{list} fehlt #{id}"
      end
    end
    assert_equal({ name: 'New', closed: false, position: 1 }, data[:statuses]['1'])
    assert_equal 'Bug', data[:trackers]['1'][:name]
    assert_equal 'Dave Lopper', data[:users]['3'][:name]
    assert_equal({ name: '1.0', project_id: 1, status: 'locked' }, data[:versions]['2'])
    assert_equal 'Low', data[:priorities]['4'][:name]
  end

  # Der Filter „ich“ trifft wie in Redmine auch, was einer Gruppe der Person zugewiesen ist.
  def test_user_names_the_groups_of_the_person
    group = Group.find(10)
    group.users << User.find(3) unless group.users.include?(User.find(3))
    assert_equal [10], build(User.find(3))[:user][:group_ids]
  end

  # „Lange unverändert“ zählt Tage in der Zeitzone der Person: Der Browser braucht sie dafür.
  def test_zone_names_the_time_zone_of_the_person
    @dlopper.pref.update!(time_zone: 'Berlin')
    zone = build(User.find(3))[:zone]
    assert_equal 'Europe/Berlin', zone[:name]
    assert_includes [3600, 7200], zone[:utc_offset]
  end

  def test_zone_without_a_chosen_time_zone_gives_the_offset_of_the_server
    @dlopper.pref.update!(time_zone: '')
    zone = build(User.find(3))[:zone]
    assert_nil zone[:name]
    assert_equal Time.now.utc_offset, zone[:utc_offset]
  end

  def test_user_and_today
    data = build(@dlopper)
    assert_equal({ id: 3, name: 'Dave Lopper', group_ids: [] }, data[:user])
    assert_equal @dlopper.today.to_s, data[:today]
  end

  # now ist die Zeit des Servers, als der Stand entstand (UTC auf Sekunden): Mit ihr vergleicht der
  # Browser, wann ein Rahmen zuletzt gespeichert wurde (at) – seine eigene Uhr kann anders gehen.
  def test_now_is_the_time_of_the_server_in_utc_to_the_second
    data = travel_to(Time.utc(2026, 12, 22, 17, 3, 11.9)) { build }
    assert_equal '2026-12-22T17:03:11Z', data[:now]
  end

  def test_frames_come_with_who_saved_them_last_and_when
    scope = AttoWbs::MapScope.new(@project, @dlopper)
    travel_to(Time.utc(2026, 12, 22, 17, 3, 11)) do
      AttoWbs::FrameStore.new(scope, @dlopper).write('x1' => { 'label' => 'A', 'color' => 'blue', 'kind' => 'nodes', 'nodes' => ['i1'] })
    end
    data = travel_to(Time.utc(2026, 12, 22, 17, 3, 12)) { build }
    assert_equal [[3, '2026-12-22T17:03:11Z']], data[:layout][:frames].map { |frame| frame.values_at(:by, :at) }
    assert_equal '2026-12-22T17:03:12Z', data[:now]
  end

  # Die Rahmen-Marke: die höchste vergebene Nummer eines Rahmens. Ein Rahmen, der nach diesem Stand entsteht,
  # trägt eine höhere – daran erkennt der Browser nach verlorener Antwort den eigenen, ohne Uhrzeiten zu vergleichen.
  def test_frame_mark_is_the_highest_frame_id
    assert_equal 0, build[:layout][:frame_mark]
    2.times { new_frame }
    assert_equal AttoWbsFrame.maximum(:id), build[:layout][:frame_mark]
    # Auch ein Rahmen, der nicht in dieser Karte liegt, zählt: Die Nummern gelten für alle.
    elsewhere = AttoWbsFrame.create!(label: 'Anderswo', color: 'red', kind: 'nodes', updated_on: Time.current)
    data = build
    assert_equal elsewhere.id, data[:layout][:frame_mark]
    assert_not_includes data[:layout][:frames].pluck(:id), elsewhere.id
  end

  # Wird der höchste Rahmen gelöscht, sinkt die Marke. Ein neuer Rahmen liegt trotzdem darüber, ein alter nie.
  def test_a_new_frame_lies_above_the_mark_even_after_the_highest_one_was_deleted
    old = new_frame
    highest = new_frame
    before = build[:layout][:frame_mark]
    AttoWbsFrameNode.where(frame_id: highest).delete_all
    AttoWbsFrame.where(id: highest).delete_all
    after = build[:layout][:frame_mark]
    made = new_frame
    assert_equal [highest, old], [before, after]
    assert_operator made, :>, before, 'die Nummer eines gelöschten Rahmens wird nicht noch einmal vergeben'
    assert(build[:layout][:frames].all? { |frame| (frame[:id] > after) == (frame[:id] == made) })
  end

  # Erst die Marke, dann die Rahmen: Ein Rahmen, der dazwischen entsteht, steht im Stand und liegt über der Marke.
  # Andersherum läge er darunter und gälte, wenn er der eigene ist, nicht als eben gesendet.
  def test_frame_mark_is_read_before_the_frames
    made = nil
    reading = AttoWbs::FrameStore.instance_method(:read)
    fresh = -> { made = new_frame }
    AttoWbs::FrameStore.define_method(:read) do |*args|
      fresh.call
      reading.bind_call(self, *args)
    end
    layout = build[:layout]
    assert_includes layout[:frames].pluck(:id), made
    assert_operator made, :>, layout[:frame_mark]
  ensure
    AttoWbs::FrameStore.define_method(:read, reading)
  end

  # Die Fassung des Servers: Weicht sie von der des Bündels ab, sagt die Karte, dass die Seite neu zu laden ist.
  def test_the_state_names_the_version_of_the_plugin
    assert_equal AttoWbs::VERSION, build[:version]
  end

  def test_without_cap_nothing_is_dropped
    data = build
    assert_equal false, data[:closed_excluded]
    assert_equal false, data[:truncated]
    assert(data[:issues].any? { |i| i[:closed] })
  end

  def test_cap_drops_closed_first
    open_count = build[:issues].count { |i| !i[:closed] }
    with_settings plugin_atto_wbs: { 'max_issues' => open_count.to_s } do
      data = build
      assert_equal true, data[:closed_excluded]
      assert_equal false, data[:truncated]
      assert_equal open_count, data[:issues].size
      assert(data[:issues].none? { |i| i[:closed] })
    end
  end

  def test_cap_truncates
    with_settings plugin_atto_wbs: { 'max_issues' => '1' } do
      data = build
      assert_equal 1, data[:issues].size
      assert_equal true, data[:truncated]
      assert_equal true, data[:closed_excluded]
    end
  end

  def test_without_cap_no_parent_is_reported_as_omitted
    assert_equal({}, build[:omitted_parents])
  end

  # Über der Ladegrenze fehlen Tickets der Karte. Ist eines davon Oberticket
  # eines geladenen Tickets, nennt die Antwort es – mit der Angabe, ob es
  # erledigt ist –, damit die Karte es nicht für „außerhalb“ hält.
  def test_cap_reports_closed_parents_that_were_left_out
    parent = Issue.generate!(project: @project, subject: 'Altes Oberticket')
    child = Issue.generate!(project: @project, subject: 'Offenes Kind', parent_issue_id: parent.id)
    # Altbestand: Redmine lässt ein offenes Ticket unter einem erledigten heute nicht mehr entstehen.
    parent.update_column(:status_id, IssueStatus.where(is_closed: true).first.id)
    open_count = build[:issues].count { |i| !i[:closed] }
    with_settings plugin_atto_wbs: { 'max_issues' => open_count.to_s } do
      data = build
      assert_equal true, data[:closed_excluded]
      assert_includes issue_ids(data), child.id
      assert_not_includes issue_ids(data), parent.id
      assert_equal({ parent.id.to_s => true }, data[:omitted_parents])
    end
  end

  def test_cap_reports_open_parents_that_were_cut_off
    child = Issue.generate!(project: @project, subject: 'Kind mit kleiner Nummer')
    parent = Issue.generate!(project: @project, subject: 'Oberticket mit großer Nummer')
    child.reload.update!(parent_issue_id: parent.id)
    open_count = build[:issues].count { |i| !i[:closed] }
    with_settings plugin_atto_wbs: { 'max_issues' => (open_count - 1).to_s } do
      data = build
      assert_equal true, data[:truncated]
      assert_includes issue_ids(data), child.id
      assert_not_includes issue_ids(data), parent.id # die höchste Nummer fällt weg
      assert_equal false, data[:omitted_parents][parent.id.to_s]
    end
  end

  # Ein Oberticket außerhalb der Karte (anderes Projekt, nicht sichtbar) bleibt
  # „außerhalb“ – auch über der Ladegrenze.
  def test_cap_does_not_report_parents_outside_the_map
    outside = Issue.generate!(project: Project.find(2), subject: 'Fremdes Oberticket')
    child = Issue.generate!(project: @project, subject: 'Kind eines fremden Tickets')
    child.update_column(:parent_id, outside.id)
    open_count = build[:issues].count { |i| !i[:closed] }
    with_settings plugin_atto_wbs: { 'max_issues' => open_count.to_s } do
      data = build
      assert_equal true, data[:closed_excluded]
      assert_includes issue_ids(data), child.id
      assert_not_includes data[:omitted_parents].keys, outside.id.to_s
    end
  end

  def test_invalid_cap_falls_back_to_default
    with_settings plugin_atto_wbs: { 'max_issues' => 'abc' } do
      assert_equal false, build[:truncated]
    end
  end

  def test_result_is_json_serializable
    assert_kind_of Hash, JSON.parse(build.to_json)
  end

  def test_query_count_does_not_grow_with_issues
    build # einmalige Abfragen (Rollen, Einstellungen) vorab auslösen
    before = count_queries { build }
    20.times { Issue.generate!(project_id: 1, assigned_to_id: 2) }
    after = count_queries { build }
    assert_equal before, after
    assert_operator after, :<=, 30 # seit Etappe 5 mit Zeitbuchungen, Blockaden und Abfragen, seit 1.1.4 mit zwei Abfragen zu bearbeiteten Notizen, seit 1.1.3 mit Rahmen- und Ticket-Marke und den bearbeiteten Notizen
  end

  # --- Rechte und Tracker je Projekt (Etappe 2) ---

  def project_data(data, id)
    data[:projects].find { |p| p[:id] == id }
  end

  def test_perms_for_manager
    Role.find(1).add_permission!(:edit_own_issues)
    perms = project_data(build(User.find(2)), 1)[:perms]
    # Nur, was die Karte braucht: Ob gebuchte Zeit sichtbar ist, sagt spent_hours je Ticket.
    assert_equal({ add: true, edit: true, edit_own: true, delete: true, subtasks: true, notes: true }, perms)
  end

  def test_perms_for_non_member
    perms = project_data(build(@dlopper), 3)[:perms]
    assert_equal true, perms[:add]
    assert_equal true, perms[:edit]
    assert_equal true, perms[:notes]
    assert_equal false, perms[:delete]
    assert_equal false, perms[:subtasks]
    assert_equal false, perms[:edit_own]
  end

  def test_perms_false_on_closed_project
    @project.close
    @project.reload
    perms = project_data(build(User.find(2)), 1)[:perms]
    assert_equal [false], perms.values.uniq
    assert_equal true, project_data(build(User.find(2)), 1)[:closed]
  end

  def test_project_trackers_lists_allowed_trackers_in_order
    assert_equal [1, 2, 3], project_data(build(User.find(2)), 1)[:trackers]
  end

  def test_project_trackers_empty_without_add_permission
    Role.find(1).remove_permission!(:add_issues)
    assert_equal [], project_data(build(User.find(2)), 1)[:trackers]
  end

  def test_project_trackers_respect_role_tracker_restriction
    role = Role.find(1)
    role.set_permission_trackers('add_issues', [2])
    role.save!
    assert_equal [2], project_data(build(User.find(2)), 1)[:trackers]
  end

  def test_limits_absent_without_restriction
    assert_equal({}, project_data(build(User.find(2)), 1)[:limits])
    assert_equal({}, project_data(build(@admin), 1)[:limits])
  end

  def test_limits_list_trackers_of_restricted_permissions
    role = Role.find(1)
    role.set_permission_trackers('edit_issues', [2, 3])
    role.set_permission_trackers('delete_issues', [1])
    role.save!
    project = project_data(build(User.find(2)), 1)
    assert_equal true, project[:perms][:edit]
    assert_equal({ edit: [2, 3], delete: [1] }, project[:limits])
  end

  def test_trackers_only_from_map_projects
    foreign = Tracker.generate!(name: 'Fremdtracker')
    data = build
    assert_equal %w[1 2 3], data[:trackers].keys.sort
    assert_not_includes data[:trackers].keys, foreign.id.to_s
  end

  def test_trackers_include_tracker_of_loaded_issue_even_if_disabled_in_project
    tracker = Tracker.generate!(name: 'Abgeschaltet')
    Issue.where(id: 1).update_all(tracker_id: tracker.id)
    assert_includes build[:trackers].keys, tracker.id.to_s
  end

  # --- Anordnung (Etappe 3) ---

  def test_layout_lists_saved_entries_of_the_map
    AttoWbsNode.create!(kind: 'issue', ref_id: 1, parent_key: 'p1', along: 80, dy: -20, updated_on: Time.current)
    AttoWbsNode.create!(kind: 'project', ref_id: 3, parent_key: 'p1', side: 'L', rank: 2, updated_on: Time.current)
    AttoWbsNode.create!(kind: 'issue', ref_id: 4, parent_key: 'p2', rank: 1, updated_on: Time.current) # Projekt 2, nicht in der Karte
    layout = build[:layout]
    assert_equal({ 'i1' => { parent: 'p1', pos: [80, -20], side: nil, rank: nil },
                   'p3' => { parent: 'p1', pos: nil, side: 'L', rank: 2 } }, layout[:nodes])
  end

  def test_layout_hides_entries_of_issues_the_user_cannot_see
    AttoWbsNode.create!(kind: 'issue', ref_id: 6, parent_key: 'p5', rank: 1, updated_on: Time.current) # privates Projekt 5
    assert_equal ['i6'], build(@admin)[:layout][:nodes].keys
    assert_empty build(@dlopper)[:layout][:nodes]
  end

  def test_layout_can_save_follows_the_permission_in_the_opened_project
    assert_equal false, build(@admin)[:layout][:can_save] # Modul im Projekt nicht eingeschaltet
    @project.enable_module!(:atto_wbs)
    assert_equal true, AttoWbs::TreeBuilder.new(Project.find(1), User.find(1)).call[:layout][:can_save]
    assert_equal false, AttoWbs::TreeBuilder.new(Project.find(1), User.find(3)).call[:layout][:can_save]
    Role.find(2).add_permission!(:edit_atto_wbs_layout) # dlopper ist Entwickler in Projekt 1
    assert_equal true, AttoWbs::TreeBuilder.new(Project.find(1), User.find(3)).call[:layout][:can_save]
  end

  def test_layout_cannot_be_saved_in_a_closed_project
    Role.find(2).add_permission!(:edit_atto_wbs_layout)
    @project.enable_module!(:atto_wbs)
    @project.update_column(:status, Project::STATUS_CLOSED)
    assert_equal false, AttoWbs::TreeBuilder.new(Project.find(1), User.find(3)).call[:layout][:can_save]
  end

  def test_query_count_does_not_grow_with_layout_entries
    build
    before = count_queries { build }
    Issue.where(project_id: 1).pluck(:id).each do |id|
      AttoWbsNode.create!(kind: 'issue', ref_id: id, parent_key: 'p1', rank: id, updated_on: Time.current)
    end
    assert_equal before, count_queries { build }
  end

  # --- Benutzerdefinierte Felder (für Beschriftungen in der Änderungsliste) ---

  def test_custom_fields_lists_the_issue_fields_of_the_map
    fields = build[:custom_fields]
    assert_equal({ name: 'Database', format: 'list' }, fields['1'])
    assert_equal({ name: 'Project 1 cf', format: 'date' }, fields['9'])
    assert_equal fields.keys, fields.keys.select { |id| CustomField.find(id).is_a?(IssueCustomField) }
  end

  def test_custom_fields_skip_fields_of_projects_outside_the_map
    field = IssueCustomField.create!(name: 'Nur woanders', field_format: 'string', is_for_all: false,
                                     tracker_ids: [1], project_ids: [2])
    assert_nil build[:custom_fields][field.id.to_s]
    field.update!(project_ids: [2, 3])
    assert_equal({ name: 'Nur woanders', format: 'string' }, build[:custom_fields][field.id.to_s])
  end

  def test_custom_fields_hide_what_the_role_must_not_see
    IssueCustomField.find(2).update!(visible: false, role_ids: [1])
    assert build(User.find(2))[:custom_fields].key?('2'), 'Manager sieht das Feld'
    assert_not build(@dlopper)[:custom_fields].key?('2'), 'Entwickler sieht es nicht'
  end

  def test_query_count_does_not_grow_with_custom_fields
    build # einmalige Abfragen vorab auslösen
    few = count_queries { build }
    3.times { |n| IssueCustomField.create!(name: "Feld #{n}", field_format: 'string', is_for_all: true, tracker_ids: [1]) }
    assert_equal few, count_queries { build }
  end

  # --- Überblick (Etappe 5): gebuchte Zeit, Blockaden, Warnregeln, Abfragen ---

  def issue_data(data, id)
    data[:issues].find { |i| i[:id] == id }
  end

  def book(issue_id, hours, user = @admin)
    TimeEntry.generate!(issue: Issue.find(issue_id), hours: hours, user: user, author: user)
  end

  def block(from_id, to_id)
    IssueRelation.new(issue_from: Issue.find(from_id), issue_to: Issue.find(to_id), relation_type: 'blocks').save!(validate: false)
  end

  def test_spent_hours_sums_the_time_entries_of_each_issue
    TimeEntry.delete_all
    book(1, 1.5)
    book(1, 2.25)
    book(7, 0.5)
    data = build
    assert_equal 3.75, issue_data(data, 1)[:spent_hours]
    assert_equal 0.5, issue_data(data, 7)[:spent_hours]
    assert_equal 0.0, issue_data(data, 2)[:spent_hours]
    assert_kind_of Float, issue_data(data, 2)[:spent_hours]
  end

  def test_spent_hours_is_nil_without_the_right_to_see_time_entries
    TimeEntry.delete_all
    book(1, 1.5)
    Role.find(2).remove_permission!(:view_time_entries) # dlopper ist Entwickler in Projekt 1
    Role.non_member.remove_permission!(:view_time_entries)
    data = build(@dlopper)
    assert(data[:issues].select { |i| i[:project_id] == 1 }.all? { |i| i[:spent_hours].nil? })
    assert data[:issues].first.key?(:spent_hours)
  end

  # Ohne das Modul Zeiterfassung zeigt Redmine im Projekt niemandem gebuchte
  # Zeit: Dort gilt 0 – sonst fehlte die Summe an jedem Knoten darüber.
  def test_spent_hours_are_zero_where_time_tracking_is_switched_off
    TimeEntry.delete_all
    Project.find(3).enable_module!(:time_tracking)
    book(1, 1.5)
    book(5, 2.0) # Ticket 5 liegt im Unterprojekt 3
    assert_equal 2.0, issue_data(build, 5)[:spent_hours]
    Project.find(3).disable_module!(:time_tracking)
    data = build
    assert_equal 0.0, issue_data(data, 5)[:spent_hours]
    assert_equal 1.5, issue_data(data, 1)[:spent_hours]
    assert_equal 0.0, issue_data(build(@dlopper), 5)[:spent_hours]
  end

  def test_spent_hours_follow_the_time_entry_visibility_of_the_role
    TimeEntry.delete_all
    book(1, 1.5, @admin)
    book(1, 2.0, @dlopper)
    Role.find(2).update!(time_entries_visibility: 'own')
    assert_equal 2.0, issue_data(build(@dlopper), 1)[:spent_hours]
    assert_equal 3.5, issue_data(build, 1)[:spent_hours]
  end

  def test_blocked_by_lists_open_visible_blockers
    IssueRelation.delete_all
    block(2, 1)  # offen, in der Karte
    block(8, 1)  # erledigt
    block(4, 1)  # offen, Projekt 2: außerhalb der Karte, aber sichtbar
    block(1, 3)  # 1 blockiert 3
    data = build
    assert_equal [2, 4], issue_data(data, 1)[:blocked_by]
    assert_equal [1], issue_data(data, 3)[:blocked_by]
    assert_not issue_data(data, 2).key?(:blocked_by)
  end

  def test_blocked_by_ignores_other_relation_types
    IssueRelation.delete_all
    IssueRelation.new(issue_from: Issue.find(2), issue_to: Issue.find(1), relation_type: 'relates').save!(validate: false)
    IssueRelation.new(issue_from: Issue.find(3), issue_to: Issue.find(1), relation_type: 'precedes').save!(validate: false)
    assert_not issue_data(build, 1).key?(:blocked_by)
  end

  def test_blocked_by_hides_blockers_the_user_cannot_see
    IssueRelation.delete_all
    hidden = Issue.generate!(project_id: 5, subject: 'Im privaten Unterprojekt') # dlopper ist dort kein Mitglied
    block(hidden.id, 1)
    block(2, 1)
    assert_equal [2, hidden.id], issue_data(build, 1)[:blocked_by]
    assert_equal [2], issue_data(build(@dlopper), 1)[:blocked_by]
  end

  def test_warnings_come_from_the_plugin_settings
    assert_equal({ rules: { overdue: true, unassigned: true, unestimated: true, blocked: true, stale: true }, stale_days: 30 },
                 build[:warnings])
    with_settings plugin_atto_wbs: { 'warn_stale' => '0', 'stale_days' => '14' } do
      data = build
      assert_equal false, data[:warnings][:rules][:stale]
      assert_equal true, data[:warnings][:rules][:overdue]
      assert_equal 14, data[:warnings][:stale_days]
    end
  end

  def test_queries_list_what_the_user_may_use
    IssueQuery.delete_all
    filters = { 'status_id' => { operator: 'o', values: [''] } }
    common = { user: @admin, visibility: IssueQuery::VISIBILITY_PUBLIC, filters: filters }
    IssueQuery.create!(common.merge(name: 'Zebra', project: @project))
    IssueQuery.create!(common.merge(name: 'Alle', project: nil))
    IssueQuery.create!(common.merge(name: 'Fremd', project: Project.find(2)))
    IssueQuery.create!(common.merge(name: 'Privat', project: @project, user: User.find(2), visibility: IssueQuery::VISIBILITY_PRIVATE))
    assert_equal %w[Alle Zebra], build(@dlopper)[:queries].map { |q| q[:name] }
    assert_equal %w[id name], build(@dlopper)[:queries].first.keys.map(&:to_s).sort
  end

  def test_query_count_does_not_grow_with_time_entries_and_relations
    IssueRelation.delete_all
    build
    before = count_queries { build }
    10.times do
      one = Issue.generate!(project_id: 1)
      two = Issue.generate!(project_id: 1)
      block(one.id, two.id)
      book(one.id, 1.0)
    end
    assert_equal before, count_queries { build }
  end

  private

  # Legt einen Rahmen um Ticket 1 an und liefert seine Nummer.
  def new_frame
    store = AttoWbs::FrameStore.new(AttoWbs::MapScope.new(@project, @dlopper), @dlopper)
    store.write('x1' => { 'label' => 'A', 'color' => 'blue', 'kind' => 'nodes', 'nodes' => ['i1'] })[:created].fetch('x1')[1..].to_i
  end

  def count_queries
    count = 0
    counter = lambda do |*, payload|
      count += 1 unless payload[:cached] || %w[SCHEMA TRANSACTION].include?(payload[:name])
    end
    ActiveSupport::Notifications.subscribed(counter, 'sql.active_record') { yield }
    count
  end
end
