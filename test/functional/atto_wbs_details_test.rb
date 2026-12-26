# frozen_string_literal: true

require File.expand_path('../test_helper', __dir__)

# Der Endpunkt details: was ein Ticket gerade erlaubt, dazu Beschreibung,
# benutzerdefinierte Felder und Verlauf. Geprüft über den Controller, weil
# Redmines Textformatierung und Verlaufstexte den View-Kontext brauchen.
#
# Fixtures: jsmith (2) ist Manager (Rolle 1) in Projekt 1, dlopper (3)
# Entwickler (Rolle 2). Ticket 1: Tracker 1, Status 1, Priorität 4, Autor
# jsmith, Journale 1 (admin) und 2 (jsmith). Ticket 4 liegt in Projekt 2,
# Ticket 14 ist privat (Projekt 3). Felder für Tracker 1 in Projekt 1:
# 1 Database (Liste), 2 Searchable field (Text), 6 Float field, 8 Custom
# date, 9 Project 1 cf (Datum).
class AttoWbsDetailsTest < Redmine::ControllerTest
  tests AttoWbsController

  def setup
    [1, 3, 4, 5, 6].each { |id| Project.find(id).enable_module!(:issue_tracking) }
    @project = Project.find(1)
    @project.enable_module!(:atto_wbs)
    Role.find(1).add_permission!(:view_atto_wbs)
    Role.find(2).add_permission!(:view_atto_wbs)
    @request.session[:user_id] = 2
  end

  def details(params = {})
    get :details, params: { project_id: 1 }.merge(params)
    assert_response :success
    JSON.parse(response.body)
  end

  def issue_detail(id, params = {})
    details({ ids: id.to_s }.merge(params)).dig('issues', id.to_s)
  end

  def as(user_id)
    @request.session[:user_id] = user_id
  end

  def field(detail, id)
    detail['custom_fields'].find { |f| f['id'] == id }
  end

  # --- Zugang ---

  def test_details_requires_permission
    Role.find(1).remove_permission!(:view_atto_wbs)
    get :details, params: { project_id: 1, ids: '1' }
    assert_response :forbidden
  end

  def test_details_without_session_answers_401
    @request.session.clear
    @request.headers['Accept'] = 'application/json'
    get :details, params: { project_id: 1, ids: '1' }
    assert_response :unauthorized
  end

  def test_details_is_not_cached_by_the_browser
    details(ids: '1')
    assert_match(/no-store/, response.headers['Cache-Control'].to_s)
  end

  def test_empty_request_answers_empty
    assert_equal({ 'issues' => {}, 'new' => {}, 'users' => {}, 'versions' => {} }, details)
  end

  def test_too_many_ids_are_rejected
    get :details, params: { project_id: 1, ids: (1..101).to_a.join(',') }
    assert_response :unprocessable_entity
    assert JSON.parse(response.body)['error'].present?
  end

  def test_hundred_ids_are_accepted
    details(ids: (1..100).to_a.join(','))
  end

  def test_broken_ids_are_rejected
    ['1,abc', '1;2', '-1', '1,,2', '1.5'].each do |ids|
      get :details, params: { project_id: 1, ids: ids }
      assert_response :unprocessable_entity, "ids=#{ids}"
    end
  end

  def test_broken_new_is_rejected
    ['1', '1:', 'a:b', '1:1:1', ([+'1:1'] * 21).join(',')].each do |fresh|
      get :details, params: { project_id: 1, new: fresh }
      assert_response :unprocessable_entity, "new=#{fresh}"
    end
  end

  # --- Sichtbarkeit ---

  def test_issue_outside_the_map_is_missing
    assert_equal({}, details(ids: '4')['issues'])
  end

  def test_invisible_issue_is_missing
    Issue.where(id: 14).update_all(author_id: 1) # privat und nicht mehr von jsmith
    assert_not Issue.find(14).visible?(User.find(2))
    assert_equal({}, details(ids: '14')['issues'])
  end

  def test_unknown_issue_is_missing
    assert_equal ['1'], details(ids: '1,999999')['issues'].keys
  end

  # --- Grunddaten ---

  def test_stamp_description_and_flags
    detail = issue_detail(1)
    assert_equal Issue.find(1).updated_on.utc.iso8601, detail['updated_on']
    assert_equal 'Unable to print recipes', detail['description']
    assert_includes detail['description_html'], 'Unable to print recipes'
    assert_equal true, detail['editable']
    assert_equal true, detail['can_comment']
    assert_not detail.key?('journals')
  end

  def test_description_is_rendered_by_redmine_and_escaped
    Issue.find(1).update_column(:description, "<script>alert(1)</script>\r\n\r\n*fett*")
    with_settings text_formatting: 'textile' do
      detail = issue_detail(1)
      assert_equal "<script>alert(1)</script>\n\n*fett*", detail['description']
      assert_includes detail['description_html'], '<strong>fett</strong>'
      assert_not_includes detail['description_html'], '<script>'
    end
  end

  # Wiki-Links eines Tickets aus einem Unterprojekt führen in dessen Wiki, nicht in das des geöffneten Projekts.
  def test_description_of_an_issue_in_a_subproject_links_into_its_own_project
    sub = Project.find(3)
    sub.enable_module!(:wiki)
    Wiki.create!(project: sub, start_page: 'Start')
    Issue.find(5).update_column(:description, 'Siehe [[Start]]')
    as(1)
    html = issue_detail(5)['description_html']
    assert_includes html, "/projects/#{sub.identifier}/wiki/Start"
    assert_not_includes html, "/projects/#{@project.identifier}/wiki/Start"
  end

  def test_notes_of_an_issue_in_a_subproject_link_into_its_own_project
    sub = Project.find(3)
    sub.enable_module!(:wiki)
    Wiki.create!(project: sub, start_page: 'Start')
    Journal.create!(journalized: Issue.find(5), user: User.find(1), notes: 'Siehe [[Start]]')
    as(1)
    html = issue_detail(5, history: '1')['journals'].first['notes_html']
    assert_includes html, "/projects/#{sub.identifier}/wiki/Start"
  end

  def test_issue_without_edit_permission_is_not_editable
    Role.find(2).remove_permission!(:edit_issues, :edit_own_issues)
    as 3
    detail = issue_detail(1)
    assert_equal false, detail['editable']
    assert_equal true, detail['can_comment']
  end

  def test_comment_needs_its_permission
    Role.find(2).remove_permission!(:add_issue_notes)
    as 3
    assert_equal false, issue_detail(1)['can_comment']
  end

  def test_closed_project_allows_nothing
    @project.update_column(:status, Project::STATUS_CLOSED)
    detail = issue_detail(1)
    assert_equal false, detail['editable']
    assert_equal false, detail['can_comment']
  end

  # --- Auswahlwerte ---

  def test_status_choices_follow_the_workflow
    WorkflowTransition.delete_all
    WorkflowTransition.create!(role_id: 1, tracker_id: 1, old_status_id: 1, new_status_id: 2)
    WorkflowTransition.create!(role_id: 2, tracker_id: 1, old_status_id: 1, new_status_id: 3)
    assert_equal [1, 2], issue_detail(1)['choices']['status_id']
    as 3
    assert_equal [1, 3], issue_detail(1)['choices']['status_id']
  end

  def test_status_choices_are_what_redmine_allows
    allowed = Issue.find(1).new_statuses_allowed_to(User.find(2)).map(&:id)
    assert_operator allowed.size, :>, 1
    assert_equal allowed.sort, issue_detail(1)['choices']['status_id'].sort
  end

  def test_current_status_stays_a_choice_without_any_transition
    WorkflowTransition.delete_all
    assert_equal [1], issue_detail(1)['choices']['status_id']
  end

  def test_assignee_choices_come_from_the_project
    data = details(ids: '1')
    choices = data['issues']['1']['choices']['assigned_to_id']
    assert_equal Issue.find(1).assignable_users.map(&:id).sort, choices.sort
    assert_includes choices, 3
    assert_not_includes choices, 4 # kein Mitglied
    assert_equal 'Dave Lopper', data['users']['3']['name']
  end

  def test_version_choices_are_the_assignable_versions
    data = details(ids: '1')
    choices = data['issues']['1']['choices']['fixed_version_id']
    assert_equal Issue.find(1).assignable_versions.map(&:id).sort, choices.sort
    assert choices.any?
    version = Version.find(choices.first)
    assert_equal({ 'name' => version.name, 'project_id' => version.project_id, 'status' => version.status },
                 data['versions'][version.id.to_s])
  end

  def test_closed_current_version_stays_a_choice
    Issue.find(1).update_column(:fixed_version_id, 1) # Version 1 ist geschlossen
    assert_equal 'closed', Version.find(1).status
    assert_includes issue_detail(1)['choices']['fixed_version_id'], 1
    assert_not_includes issue_detail(2)['choices']['fixed_version_id'], 1
  end

  def test_tracker_choices_are_the_allowed_target_trackers
    @project.trackers = Tracker.where(id: [1, 2])
    assert_equal [1, 2], issue_detail(1)['choices']['tracker_id'].sort
  end

  def test_priority_choices_are_the_active_priorities_and_the_current_one
    IssuePriority.find(4).update!(active: false)
    active = IssuePriority.active.pluck(:id)
    assert_equal (active + [4]).sort, issue_detail(1)['choices']['priority_id'].sort # Ticket 1 hat Priorität 4
    assert_equal active.sort, issue_detail(2)['choices']['priority_id'].sort
  end

  # --- Sperren ---

  def test_readonly_and_required_fields_from_the_workflow
    WorkflowPermission.create!(role_id: 1, tracker_id: 1, old_status_id: 1, field_name: 'due_date', rule: 'readonly')
    WorkflowPermission.create!(role_id: 1, tracker_id: 1, old_status_id: 1, field_name: 'start_date', rule: 'required')
    WorkflowPermission.create!(role_id: 1, tracker_id: 1, old_status_id: 1, field_name: '2', rule: 'readonly')
    WorkflowPermission.create!(role_id: 1, tracker_id: 1, old_status_id: 1, field_name: '6', rule: 'required')
    detail = issue_detail(1)
    assert_equal %w[cf_2 due_date], detail['readonly'].sort
    assert_equal %w[cf_6 start_date], detail['required'].sort
  end

  def test_required_custom_field_is_required
    IssueCustomField.find(2).update!(is_required: true)
    assert_includes issue_detail(1)['required'], 'cf_2'
  end

  def test_disabled_core_field_is_hidden
    Tracker.find(1).update!(core_fields: Tracker::CORE_FIELDS - %w[estimated_hours fixed_version_id])
    assert_equal %w[estimated_hours fixed_version_id], issue_detail(1)['hidden'].sort
    assert_equal [], issue_detail(2)['hidden'] # Tracker 2
  end

  def test_parent_values_computed_from_subtasks_are_derived
    Issue.generate!(project_id: 1, tracker_id: 1, parent_issue_id: 1)
    with_settings parent_issue_dates: 'derived', parent_issue_priority: 'derived', parent_issue_done_ratio: 'derived' do
      assert_equal %w[done_ratio due_date priority_id start_date], issue_detail(1)['derived'].sort
      assert_equal [], issue_detail(2)['derived']
    end
    with_settings parent_issue_dates: 'independent', parent_issue_priority: 'independent',
                  parent_issue_done_ratio: 'independent' do
      assert_equal [], issue_detail(1)['derived']
    end
  end

  def test_done_ratio_by_status_is_derived
    with_settings issue_done_ratio: 'issue_status' do
      assert_equal ['done_ratio'], issue_detail(2)['derived']
    end
  end

  # --- Benutzerdefinierte Felder ---

  def test_custom_fields_with_value_format_and_choices
    issue = Issue.find(1)
    issue.custom_field_values = { '1' => 'MySQL', '2' => 'abc' }
    issue.save!
    detail = issue_detail(1)
    assert_equal [1, 2, 6, 8, 9], detail['custom_fields'].map { |f| f['id'] }.sort
    database = field(detail, 1)
    assert_equal 'Database', database['name']
    assert_equal 'list', database['format']
    assert_equal false, database['multiple']
    assert_equal 'MySQL', database['value']
    assert_equal %w[MySQL PostgreSQL Oracle], database['choices'].map { |c| c['value'] }
    assert_equal %w[MySQL PostgreSQL Oracle], database['choices'].map { |c| c['label'] }
    assert_equal true, database['editable']
    text = field(detail, 2)
    assert_equal 'string', text['format']
    assert_equal 'abc', text['value']
    assert_nil text['choices']
    assert_equal %w[date 2009-12-01], field(detail, 8).values_at('format', 'value')
  end

  # Ein Wert, den das Feld nicht mehr anbietet, bleibt wählbar: Sonst erschiene das Feld in der
  # Seitenleiste leer, und bei einer Mehrfachauswahl fiele er beim Bearbeiten still weg.
  def test_current_custom_value_stays_a_choice_when_the_field_no_longer_offers_it
    issue = Issue.find(1)
    issue.custom_field_values = { '1' => 'MySQL' }
    issue.save!
    IssueCustomField.find(1).update!(possible_values: %w[PostgreSQL Oracle])
    database = field(issue_detail(1), 1)
    assert_equal 'MySQL', database['value']
    assert_equal %w[PostgreSQL Oracle MySQL], database['choices'].map { |c| c['value'] }
  end

  def test_locked_user_in_a_user_field_stays_a_choice_with_its_name
    cf = IssueCustomField.create!(name: 'Prüfer', field_format: 'user', is_for_all: true, tracker_ids: [1])
    CustomValue.create!(custom_field: cf, customized: Issue.find(1), value: '5') # Dave2 Lopper2 ist gesperrt
    choices = field(issue_detail(1), cf.id)['choices']
    assert_includes choices, { 'value' => '5', 'label' => User.find(5).name }
  end

  def test_multiple_custom_field_value_is_a_list
    IssueCustomField.find(1).update!(multiple: true)
    issue = Issue.find(1)
    issue.custom_field_values = { '1' => %w[MySQL Oracle] }
    issue.save!
    database = field(issue_detail(1), 1)
    assert_equal true, database['multiple']
    assert_equal %w[MySQL Oracle], database['value'].sort
  end

  def test_empty_multiple_custom_field_is_an_empty_list
    IssueCustomField.find(1).update!(multiple: true)
    assert_equal [], field(issue_detail(1), 1)['value']
  end

  def test_user_custom_field_offers_names
    cf = IssueCustomField.create!(name: 'Prüfer', field_format: 'user', is_for_all: true, tracker_ids: [1])
    choices = field(issue_detail(1), cf.id)['choices']
    assert_includes choices, { 'value' => '3', 'label' => 'Dave Lopper' }
    assert(choices.all? { |c| c['value'].match?(/\A\d+\z/) }, 'Auswahl enthält Platzhalter')
  end

  def test_custom_field_of_complex_format_is_shown_but_not_editable
    cf = IssueCustomField.create!(name: 'Verweis', field_format: 'link', is_for_all: true, tracker_ids: [1])
    issue = Issue.find(1)
    issue.custom_field_values = { cf.id.to_s => 'https://example.net/x' }
    issue.save!
    link = field(issue_detail(1), cf.id)
    assert_equal false, link['editable']
    assert_equal 'https://example.net/x', link['value']
  end

  def test_readonly_custom_field_is_not_editable
    WorkflowPermission.create!(role_id: 1, tracker_id: 1, old_status_id: 1, field_name: '2', rule: 'readonly')
    detail = issue_detail(1)
    assert_equal false, field(detail, 2)['editable']
    assert_equal true, field(detail, 6)['editable']
  end

  def test_custom_fields_of_a_not_editable_issue_are_not_editable
    Role.find(2).remove_permission!(:edit_issues, :edit_own_issues)
    as 3
    assert(issue_detail(1)['custom_fields'].none? { |f| f['editable'] })
  end

  def test_invisible_custom_field_is_missing
    IssueCustomField.find(2).update!(visible: false, role_ids: [1])
    assert field(issue_detail(1), 2)
    as 3
    assert_nil field(issue_detail(1), 2)
  end

  # --- Verlauf ---

  def test_history_only_on_request
    detail = issue_detail(1, history: '1')
    assert_equal [2, 1], detail['journals'].map { |j| j['id'] } # neueste zuerst
    newest = detail['journals'].first
    assert_equal 'John Smith', newest['user']
    assert_equal Journal.find(2).created_on.utc.iso8601, newest['at']
    assert_includes newest['notes_html'], 'Some notes with Redmine links'
    assert_kind_of Array, newest['details']
  end

  # Der Verlauf lädt je Ticket alle Einträge; die Seitenleiste zeigt ihn nur für ein einzelnes Ticket.
  def test_history_is_only_given_for_a_single_issue
    get :details, params: { project_id: 1, ids: '1,2', history: '1' }
    assert_response 422
    get :details, params: { project_id: 1, ids: '1,2' }
    assert_response :success
  end

  def test_history_names_field_changes_in_words
    issue = Issue.find(1)
    issue.init_journal(User.find(2))
    issue.status_id = 2
    issue.save!
    texts = issue_detail(1, history: '1')['journals'].first['details']
    assert_equal 1, texts.size
    assert_match(/Status/, texts.first)
    assert_match(/New/, texts.first)
    assert_match(/Assigned/, texts.first)
    assert_no_match(/</, texts.first)
  end

  def test_private_notes_need_the_permission
    Journal.find(2).update_column(:private_notes, true)
    Role.find(2).remove_permission!(:view_private_notes)
    assert_equal [2, 1], issue_detail(1, history: '1')['journals'].map { |j| j['id'] }
    as 3
    assert_equal [1], issue_detail(1, history: '1')['journals'].map { |j| j['id'] }
  end

  def test_history_is_limited_to_the_latest_entries
    issue = Issue.find(1)
    35.times do |n|
      Journal.create!(journalized: issue, user_id: 2, notes: "Notiz #{n}", created_on: Time.now + n)
    end
    detail = issue_detail(1, history: '1')
    assert_equal 30, detail['journals'].size
    assert_includes detail['journals'].first['notes_html'], 'Notiz 34'
    assert_equal 7, detail['journals_more']
  end

  # --- Neue Tickets ---

  def test_details_for_a_new_issue
    data = details(new: '1:1')
    detail = data['new']['1:1']
    fresh = Issue.new(project: @project, tracker: Tracker.find(1), author: User.find(2))
    assert_nil detail['updated_on']
    assert_equal true, detail['editable']
    assert_equal '', detail['description']
    assert_equal fresh.new_statuses_allowed_to(User.find(2)).map(&:id).sort, detail['choices']['status_id'].sort
    assert_equal fresh.assignable_users.map(&:id).sort, detail['choices']['assigned_to_id'].sort
    assert_equal [1, 2, 6, 8, 9], detail['custom_fields'].map { |f| f['id'] }.sort
    assert_not detail.key?('journals')
  end

  def test_new_issue_names_required_fields
    IssueCustomField.find(2).update!(is_required: true)
    WorkflowPermission.create!(role_id: 1, tracker_id: 1, old_status_id: 1, field_name: 'due_date', rule: 'required')
    assert_equal %w[cf_2 due_date], details(new: '1:1')['new']['1:1']['required'].sort
  end

  def test_new_issue_custom_field_carries_its_default
    IssueCustomField.find(2).update!(default_value: 'Vorgabe')
    assert_equal 'Vorgabe', field(details(new: '1:1')['new']['1:1'], 2)['value']
  end

  def test_new_in_a_project_outside_the_map_is_missing
    assert_equal({}, details(new: '2:1')['new'])
  end

  def test_new_with_a_tracker_the_project_lacks_is_missing
    @project.trackers = Tracker.where(id: [1, 2])
    assert_equal ['1:2'], details(new: '1:2,1:3')['new'].keys
  end

  def test_new_without_add_permission_is_missing
    Role.find(2).remove_permission!(:add_issues)
    as 3
    assert_equal({}, details(new: '1:1')['new'])
  end

  # --- Der Stand eines Tickets (state=1) ---
  # Die Karte fragt ihn, wenn ein geändertes Ticket im geladenen Stand fehlt (Ladegrenze): Nur was Redmine so führt,
  # wie es hinausging, nennt sie „gespeichert“.

  # Die Zeilen der Karte (data.issues[]), wie der Browser sie als JSON bekommt.
  def map_rows(user_id = 2)
    rows = JSON.parse(AttoWbs::TreeBuilder.new(@project, User.find(user_id)).call.to_json)['issues']
    rows.index_by { |row| row['id'] }
  end

  def test_state_is_the_row_the_map_carries
    Issue.find(1).update_columns(start_date: '2026-12-01', due_date: '2026-12-24', estimated_hours: 2.5, done_ratio: 30,
                                 assigned_to_id: 3, fixed_version_id: 2, parent_id: nil)
    rows = map_rows
    answer = details(ids: '1,2,3', state: '1')['issues']
    [1, 2, 3].each do |id|
      # Gebuchte Zeit und Blocker führt nur die Karte: Sie hängen nicht am Ticket allein. Fassung und Verlaufsmarke
      # braucht nur das Löschen, und das geht von der Karte aus.
      assert_equal rows.fetch(id).except('spent_hours', 'blocked_by', 'lock_version', 'journal'), answer.fetch(id.to_s)['state'], "Ticket #{id}"
    end
    assert_equal %w[assigned_to_id author_id closed done_ratio due_date estimated_hours fixed_version_id id parent_id
                    priority_id project_id start_date status_id subject tracker_id updated_on],
                 answer['1']['state'].keys.sort
    assert_equal ['2026-12-01', '2026-12-24', 2.5, 30, false], answer['1']['state'].values_at('start_date', 'due_date', 'estimated_hours', 'done_ratio', 'closed')
  end

  def test_state_of_a_closed_issue_the_map_does_not_load
    closed = Issue.find(8) # Projekt 1, Status 5 (erledigt)
    open_count = @project.issues.open.count
    with_settings plugin_atto_wbs: { 'max_issues' => open_count.to_s } do
      assert_not_includes map_rows.keys, closed.id # über der Ladegrenze lädt die Karte es nicht
      state = issue_detail(closed.id, state: '1')['state']
      assert_equal [closed.id, 5, true, closed.subject], state.values_at('id', 'status_id', 'closed', 'subject')
    end
  end

  def test_without_state_the_answer_is_unchanged
    plain = details(ids: '1,2', new: '1:1')
    assert(plain['issues'].values.none? { |detail| detail.key?('state') })
    assert_not plain['new']['1:1'].key?('state')
    ['0', 'true', ''].each do |value|
      assert_equal plain, details(ids: '1,2', new: '1:1', state: value), "state=#{value}"
    end
    with = details(ids: '1,2', new: '1:1', state: '1')
    assert(with['issues'].values.all? { |detail| detail['state'].is_a?(Hash) })
    assert_equal plain, with.merge('issues' => with['issues'].transform_values { |detail| detail.except('state') })
    assert_not with['new']['1:1'].key?('state') # ein Ticket, das es noch nicht gibt, hat keinen Stand
  end

  def test_state_goes_with_the_history
    detail = details(ids: '1', history: '1', state: '1').dig('issues', '1')
    assert detail.key?('journals')
    assert_equal 1, detail['state']['id']
  end

  def test_state_of_an_issue_the_person_may_not_see_is_missing
    Issue.where(id: 14).update_all(author_id: 1) # privat und nicht mehr von jsmith
    assert_not Issue.find(14).visible?(User.find(2))
    # 4: außerhalb der Karte, 14: nicht sichtbar, 999999: gibt es nicht
    answer = details(ids: '1,4,14,999999', state: '1')['issues']
    assert_equal ['1'], answer.keys
    assert_equal 1, answer['1']['state']['id']
    # Wer Tickets nur sehen darf, wenn sie ihm gehören oder zugewiesen sind, bekommt auch nur deren Stand.
    Role.find(2).update!(issues_visibility: 'own')
    as 3
    own = Issue.where(project_id: 1).select { |issue| issue.visible?(User.find(3)) }.map { |issue| issue.id.to_s }
    assert_not_includes own, '1'
    answer = details(ids: Issue.where(project_id: 1).pluck(:id).join(','), state: '1')['issues']
    assert_equal own.sort, answer.keys.sort
    assert_equal own.sort, answer.values.map { |detail| detail['state']['id'].to_s }.sort
  end
end
