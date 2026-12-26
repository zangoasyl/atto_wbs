# frozen_string_literal: true

require File.expand_path('../test_helper', __dir__)

class AttoWbsControllerTest < Redmine::ControllerTest
  include AttoWbsTestHelper

  def setup
    @project = Project.find(1)
    @project.enable_module!(:atto_wbs)
    Role.find(1).add_permission!(:view_atto_wbs)
    @request.session[:user_id] = 2 # jsmith, Manager in Projekt 1
  end

  def test_show_requires_module
    @project.disable_module!(:atto_wbs)
    get :show, params: { project_id: 1 }
    assert_response :forbidden
  end

  def test_show_requires_permission
    Role.find(1).remove_permission!(:view_atto_wbs)
    get :show, params: { project_id: 1 }
    assert_response :forbidden
  end

  def test_show_renders_container
    get :show, params: { project_id: 1 }
    assert_response :success
    assert_select 'div#atto-wbs[data-data-url=?]', '/projects/ecookbook/atto_wbs/data'
    assert_select 'div#atto-wbs[data-project-key=?]', 'p1'
    assert_select 'div#atto-wbs[data-details-url=?]', '/projects/ecookbook/atto_wbs/details'
    assert_select 'div#atto-wbs[data-issues-url=?]', '/issues'
    assert_select 'div#atto-wbs[data-projects-url=?]', '/projects'
    assert_select 'div#atto-wbs[data-user-id=?]', '2'
    script = css_select('script#atto-wbs-i18n').first
    assert script, 'Übersetzungen fehlen'
    assert_kind_of Hash, JSON.parse(script.text)
  end

  def test_show_loads_assets_only_here
    get :show, params: { project_id: 1 }
    assert_select 'head script[src*=?]', 'plugin_assets/atto_wbs/atto_wbs'
    assert_select 'head link[href*=?]', 'plugin_assets/atto_wbs/atto_wbs'
  end

  def test_menu_item
    get :show, params: { project_id: 1 }
    assert_select '#main-menu a.atto-wbs.selected', text: 'attoWBS'
  end

  def test_show_allowed_on_closed_project
    @project.update_column(:status, Project::STATUS_CLOSED)
    get :show, params: { project_id: 1 }
    assert_response :success
  end

  def test_i18n_falls_back_to_english
    User.find(2).update!(language: 'fr')
    get :show, params: { project_id: 1 }
    dict = JSON.parse(css_select('script#atto-wbs-i18n').first.text)
    assert_equal I18n.t('atto_wbs.js.loading', locale: :en), dict['loading']
  end

  def test_data_returns_json
    get :data, params: { project_id: 1 }
    assert_response :success
    assert_equal 'application/json', response.media_type
    data = JSON.parse(response.body)
    assert_equal 'p1', data['root']
    assert_kind_of Array, data['issues']
    assert(data['issues'].any? { |i| i['id'] == 1 && i['subject'] == 'Cannot print recipes' })
    assert_equal 'John Smith', data['user']['name']
  end

  # Rahmen nennen, wer sie zuletzt gespeichert hat und wann; der Stand nennt die Zeit des Servers.
  def test_data_names_the_time_of_the_server_and_who_saved_a_frame_when
    frame = AttoWbsFrame.create!(label: 'A', color: 'blue', kind: 'nodes', updated_by_id: 3, updated_on: Time.utc(2026, 12, 22, 17, 3, 11))
    AttoWbsFrameNode.create!(frame_id: frame.id, kind: 'issue', ref_id: 1)
    travel_to(Time.utc(2026, 12, 22, 17, 5, 0)) { get :data, params: { project_id: 1 } }
    data = JSON.parse(response.body)
    assert_equal '2026-12-22T17:05:00Z', data['now']
    assert_equal [{ 'id' => frame.id, 'label' => 'A', 'color' => 'blue', 'kind' => 'nodes', 'nodes' => ['i1'],
                    'by' => 3, 'at' => '2026-12-22T17:03:11Z' }], data['layout']['frames']
  end

  def test_data_requires_permission
    Role.find(1).remove_permission!(:view_atto_wbs)
    get :data, params: { project_id: 1 }
    assert_response :forbidden
  end

  def test_data_is_not_cached_by_the_browser
    get :data, params: { project_id: 1 }
    assert_match(/no-store/, response.headers['Cache-Control'].to_s)
  end

  # Redmine beantwortet JSON-Anfragen ohne Anmeldung von sich aus mit 403.
  # Die Karte muss „Sitzung abgelaufen“ von „kein Recht“ unterscheiden können.
  def test_data_without_session_answers_401
    @request.session.clear
    @request.headers['Accept'] = 'application/json'
    get :data, params: { project_id: 1 }
    assert_response :unauthorized
  end

  def test_data_without_right_but_with_session_answers_403
    Role.find(1).remove_permission!(:view_atto_wbs)
    @request.headers['Accept'] = 'application/json'
    get :data, params: { project_id: 1 }
    assert_response :forbidden
  end

  def test_show_without_session_redirects_to_login
    @request.session.clear
    get :show, params: { project_id: 1 }
    assert_response :redirect
    assert_match %r{/login\?back_url=}, response.location
  end

  # --- apply ---

  def test_show_has_apply_url
    get :show, params: { project_id: 1 }
    assert_select 'div#atto-wbs[data-apply-url=?]', '/projects/ecookbook/atto_wbs/apply'
  end

  # Schickt den Körper so, wie ihn der Browser schickt: als JSON, ohne
  # format-Parameter (mit format=json wertet Redmine keine Sitzung aus).
  def post_apply(project: 1, **body)
    @request.headers['CONTENT_TYPE'] = 'application/json'
    @request.headers['Accept'] = 'application/json'
    post :apply, params: { project_id: project, save: SecureRandom.uuid }.merge(body)
  end

  def rename(id, from, to)
    { op: 'update', id: id, base: { subject: from }, attrs: { subject: to } }
  end

  def results
    JSON.parse(response.body)['results']
  end

  # Die Karte holt vor jedem Speichern ein frisches Token: Nach neuer
  # Anmeldung gilt das Token der geladenen Seite nicht mehr.
  def test_token_answers_with_the_csrf_token_of_the_session
    get :token, params: { project_id: 1 }
    assert_response :success
    assert_equal 'no-store', response.headers['Cache-Control']
    token = JSON.parse(response.body)['token']
    assert_kind_of String, token
    assert_operator token.length, :>, 20
  end

  def test_token_requires_permission
    Role.find(1).remove_permission!(:view_atto_wbs)
    get :token, params: { project_id: 1 }
    assert_response :forbidden
  end

  def test_token_without_session_answers_401
    @request.session.clear
    Project.find(1).update_column(:is_public, false)
    @request.headers['Accept'] = 'application/json'
    get :token, params: { project_id: 1 }
    assert_response :unauthorized
  end

  def test_show_names_the_token_url
    get :show, params: { project_id: 1 }
    assert_select 'div#atto-wbs[data-token-url=?]', '/projects/ecookbook/atto_wbs/token'
  end

  def test_apply_updates_issue
    post_apply(changes: [rename(1, 'Cannot print recipes', 'Drucken geht nicht')])
    assert_response :success
    assert_equal 'application/json', response.media_type
    assert_equal [{ 'key' => 'i1', 'status' => 'updated' }], results
    assert_equal 'Drucken geht nicht', Issue.find(1).subject
    assert_equal 2, Issue.find(1).journals.order(:id).last.user_id
  end

  # Die Antwort bringt den neuen Stand gleich mit: Kommt sie an, kennt die
  # Karte beides; ein zweiter Abruf könnte scheitern, nachdem schon gespeichert ist.
  def test_apply_answers_with_the_fresh_map_data
    post_apply(changes: [
                 rename(1, 'Cannot print recipes', 'Drucken geht nicht'),
                 { op: 'create', key: 'n1', attrs: { project_id: 1, parent_id: 1, subject: 'Neu aus der Karte', tracker_id: 1 } }
               ])
    assert_response :success
    data = JSON.parse(response.body)['data']
    assert_equal 'p1', data['root']
    assert_equal 2, data['user']['id']
    by_subject = data['issues'].index_by { |issue| issue['subject'] }
    assert_equal 1, by_subject['Drucken geht nicht']['id']
    created = by_subject['Neu aus der Karte']
    assert_equal results.last['id'], created['id']
    assert_equal 1, created['parent_id']
    assert_equal Issue.find(1).updated_on.utc.iso8601, by_subject['Drucken geht nicht']['updated_on']
  end

  # --- Anordnung (Etappe 3) ---

  LAYOUT = { 'i1' => { 'parent' => 'p1', 'pos' => [50, 20], 'side' => nil, 'rank' => nil } }.freeze

  def test_data_includes_the_layout
    get :data, params: { project_id: 1 }
    layout = JSON.parse(response.body)['layout']
    assert_equal({ 'can_save' => false, 'frame_mark' => 0, 'nodes' => {}, 'frames' => [] }, layout)
  end

  def test_apply_saves_the_layout_with_permission
    Role.find(1).add_permission!(:edit_atto_wbs_layout)
    post_apply(changes: [], layout: { nodes: LAYOUT })
    assert_response :success
    body = JSON.parse(response.body)
    assert_equal({ 'status' => 'saved', 'saved' => 1, 'rejected' => {} }, body['layout'])
    assert_equal [], body['results']
    assert_equal({ 'can_save' => true, 'frame_mark' => 0, 'nodes' => LAYOUT, 'frames' => [] }, body['data']['layout'])
    assert_equal 2, AttoWbsNode.find_by(kind: 'issue', ref_id: 1).updated_by_id
  end

  def test_apply_layout_names_rejected_nodes
    Role.find(1).add_permission!(:edit_atto_wbs_layout)
    post_apply(changes: [], layout: { nodes: LAYOUT.merge('i4' => LAYOUT['i1'], 'i2' => { 'parent' => 'p1', 'rank' => -3 }) })
    assert_equal({ 'status' => 'saved', 'saved' => 1, 'rejected' => { 'i4' => 'unknown', 'i2' => 'invalid' } },
                 JSON.parse(response.body)['layout'])
  end

  def test_apply_layout_without_permission_is_rejected_but_changes_are_saved
    post_apply(changes: [rename(1, 'Cannot print recipes', 'X')], layout: { nodes: LAYOUT })
    assert_response :success
    body = JSON.parse(response.body)
    assert_equal 'rejected', body['layout']['status']
    assert_equal I18n.t('atto_wbs.errors.layout_not_allowed'), body['layout']['error']
    assert_equal ['updated'], body['results'].map { |result| result['status'] }
    assert_equal 'X', Issue.find(1).subject
    assert_equal 0, AttoWbsNode.count
  end

  def test_apply_layout_in_closed_project_is_rejected
    Role.find(1).add_permission!(:edit_atto_wbs_layout)
    @project.update_column(:status, Project::STATUS_CLOSED)
    post_apply(changes: [], layout: { nodes: LAYOUT })
    assert_equal 'rejected', JSON.parse(response.body)['layout']['status']
    assert_equal 0, AttoWbsNode.count
  end

  def test_apply_layout_for_a_just_created_issue
    Role.find(1).add_permission!(:edit_atto_wbs_layout)
    post_apply(changes: [{ op: 'create', key: 'n1', attrs: { project_id: 1, parent_id: nil, subject: 'Neu', tracker_id: 1 } }])
    id = results.first['id']
    post_apply(changes: [], layout: { nodes: { "i#{id}" => LAYOUT['i1'] } })
    assert_equal 1, JSON.parse(response.body)['layout']['saved']
  end

  def test_apply_without_layout_answers_without_layout
    post_apply(changes: [])
    assert_response :success
    assert_not JSON.parse(response.body).key?('layout')
  end

  def test_apply_rejects_a_malformed_layout
    Role.find(1).add_permission!(:edit_atto_wbs_layout)
    [[1, 2], 'x', { nodes: [1] }, { nodes: 'x' }, {}].each do |layout|
      post_apply(changes: [rename(1, 'Cannot print recipes', 'X')], layout: layout)
      assert_response 422, layout.inspect
    end
    assert_equal 'Cannot print recipes', Issue.find(1).subject
  end

  def test_apply_rejects_too_many_layout_nodes
    Role.find(1).add_permission!(:edit_atto_wbs_layout)
    nodes = (1..(AttoWbsController::MAX_LAYOUT_NODES + 1)).to_h { |n| ["i#{n}", nil] }
    post_apply(changes: [], layout: { nodes: nodes })
    assert_response 422
    # Die Meldung nennt die Grenze, an der es lag – nicht nur die für Ticket-Änderungen.
    assert_includes JSON.parse(response.body)['error'], AttoWbsController::MAX_LAYOUT_NODES.to_s
  end

  # --- Gestalten (Etappe 6): Astfarbe, Symbole, Rahmen gehören zur Anordnung ---

  FRAME = { 'label' => 'Phase 1', 'color' => 'blue', 'kind' => 'nodes', 'nodes' => %w[i1 i2] }.freeze

  # Aufgeräumt wird bei jedem Speichern der Anordnung, nicht nur, wenn Rahmen mitkommen.
  def test_apply_sweeps_frame_members_of_deleted_issues_with_any_layout
    Role.find(1).add_permission!(:edit_atto_wbs_layout)
    frame = AttoWbsFrame.create!(label: 'Alt', color: 'blue', kind: 'nodes', updated_by_id: 2, updated_on: Time.current)
    AttoWbsFrameNode.create!(frame_id: frame.id, kind: 'issue', ref_id: 999_999)
    post_apply(changes: [], layout: { nodes: { 'i1' => { 'color' => 'red' } } })
    assert_response :success
    assert_equal [0, 0], [AttoWbsFrame.count, AttoWbsFrameNode.count]
  end

  def test_apply_saves_color_icons_and_frames_with_the_layout_permission
    Role.find(1).add_permission!(:edit_atto_wbs_layout)
    post_apply(changes: [], layout: { nodes: { 'i1' => { 'color' => 'red', 'icons' => %w[flag star] }, 'p1' => { 'color' => 'teal' } },
                                      frames: { 'x1' => FRAME } })
    assert_response :success
    body = JSON.parse(response.body)
    id = AttoWbsFrame.first.id
    assert_equal({ 'status' => 'saved', 'saved' => 2, 'rejected' => {},
                   'frames' => { 'saved' => 1, 'rejected' => {}, 'created' => { 'x1' => "f#{id}" } } }, body['layout'])
    layout = body['data']['layout']
    assert_equal({ 'parent' => nil, 'pos' => nil, 'side' => nil, 'rank' => nil, 'color' => 'red', 'icons' => %w[flag star] },
                 layout['nodes']['i1'])
    assert_equal 'teal', layout['nodes']['p1']['color']
    at = AttoWbsFrame.first.updated_on.utc.iso8601
    assert_equal [{ 'id' => id, 'label' => 'Phase 1', 'color' => 'blue', 'kind' => 'nodes', 'nodes' => %w[i1 i2],
                    'by' => 2, 'at' => at }], layout['frames']
    assert_equal 2, AttoWbsFrame.first.updated_by_id
    # Die Zeit des Servers steht daneben, im selben Format.
    assert_match(/\A\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\z/, body['data']['now'])
    assert_operator body['data']['now'], :>=, at
  end

  def test_apply_changes_and_deletes_frames
    Role.find(1).add_permission!(:edit_atto_wbs_layout)
    post_apply(changes: [], layout: { nodes: {}, frames: { 'x1' => FRAME, 'x2' => FRAME.merge('label' => 'B') } })
    first, second = AttoWbsFrame.order(:id).pluck(:id)
    post_apply(changes: [], layout: { nodes: {}, frames: {
                 "f#{first}" => FRAME.merge('label' => 'Neu', 'nodes' => ['i3']), "f#{second}" => nil,
                 'x9' => FRAME.merge('color' => 'magenta')
               } })
    body = JSON.parse(response.body)
    assert_equal({ 'saved' => 2, 'rejected' => { 'x9' => 'invalid' }, 'created' => {} }, body['layout']['frames'])
    assert_equal [{ 'id' => first, 'label' => 'Neu', 'color' => 'blue', 'kind' => 'nodes', 'nodes' => %w[i1 i2 i3],
                    'by' => 2, 'at' => AttoWbsFrame.find(first).updated_on.utc.iso8601 }],
                 body['data']['layout']['frames']
  end

  # Ein Rahmen um mehr Knoten, als ein Rahmen fasst, wird wie jede Ablehnung je Rahmen gemeldet – mit
  # eigenem Grund, aus dem der Browser seinen Satz macht (saved_frames_full_…).
  def test_apply_names_a_frame_that_would_hold_too_many_nodes
    Role.find(1).add_permission!(:edit_atto_wbs_layout)
    crowd = (1..(AttoWbs::FrameStore::MAX_MEMBERS + 1)).map { |n| "i#{n}" }
    post_apply(changes: [], layout: { nodes: {}, frames: { 'x1' => FRAME.merge('nodes' => crowd), 'x2' => FRAME } })
    assert_response :success
    frames = JSON.parse(response.body)['layout']['frames']
    assert_equal [1, { 'x1' => 'full' }, ['x2']], [frames['saved'], frames['rejected'], frames['created'].keys]
  end

  # Über der Ladegrenze kennt der Browser nur einen Teil der Mitglieder eines Rahmens.
  # Beschriftet er ihn neu, bleiben die übrigen im Rahmen.
  def test_apply_keeps_frame_members_the_map_did_not_load
    Role.find(1).add_permission!(:edit_atto_wbs_layout)
    post_apply(changes: [], layout: { nodes: {}, frames: { 'x1' => FRAME.merge('nodes' => %w[i1 i2 i3]) } })
    id = AttoWbsFrame.first.id
    with_settings plugin_atto_wbs: { 'max_issues' => '1' } do
      get :data, params: { project_id: 1 }
      loaded = JSON.parse(response.body)['layout']['frames']
      assert_equal [%w[i1]], loaded.map { |item| item['nodes'] }
      post_apply(changes: [], layout: { nodes: {}, frames: { "f#{id}" => loaded.first.except('id').merge('label' => 'Neu') } })
      assert_response :success
      assert_equal({ 'saved' => 1, 'rejected' => {}, 'created' => {} }, JSON.parse(response.body)['layout']['frames'])
    end
    assert_equal 'Neu', AttoWbsFrame.find(id).label
    assert_equal %w[i1 i2 i3], AttoWbsFrameNode.where(frame_id: id).order(:id).map(&:key)
  end

  def test_apply_layout_without_frames_answers_without_frames
    Role.find(1).add_permission!(:edit_atto_wbs_layout)
    post_apply(changes: [], layout: { nodes: LAYOUT, frames: nil })
    assert_response :success
    assert_not JSON.parse(response.body)['layout'].key?('frames')
  end

  def test_apply_frames_without_permission_saves_nothing
    post_apply(changes: [], layout: { nodes: { 'i1' => { 'color' => 'red' } }, frames: { 'x1' => FRAME } })
    assert_response :success
    assert_equal 'rejected', JSON.parse(response.body)['layout']['status']
    assert_equal [0, 0], [AttoWbsNode.count, AttoWbsFrame.count]
  end

  def test_apply_rejects_malformed_or_too_many_frames
    Role.find(1).add_permission!(:edit_atto_wbs_layout)
    [[1], 'x', 5].each do |frames|
      post_apply(changes: [], layout: { nodes: {}, frames: frames })
      assert_response 422, frames.inspect
    end
    frames = (1..(AttoWbs::FrameStore::MAX_FRAMES + 1)).to_h { |n| ["x#{n}", FRAME] }
    post_apply(changes: [], layout: { nodes: {}, frames: frames })
    assert_response 422
    assert_equal 0, AttoWbsFrame.count
  end

  # --- Die Anordnung einer Anfrage: ganz oder gar nicht ---

  # Scheitert das Speichern der Rahmen endgültig (hier: jeder Anlauf endet als Opfer eines Deadlocks),
  # ist auch von den Plätzen derselben Anfrage nichts gespeichert – und die Antwort sagt das, statt mit
  # einem Fehler 500 offenzulassen, was gilt. Die Ticket-Änderungen davor sind gespeichert und gemeldet.
  def test_apply_saves_nothing_of_the_layout_when_saving_the_frames_fails_for_good
    Role.find(1).add_permission!(:edit_atto_wbs_layout)
    AttoWbs::Retry.stubs(:wait)
    AttoWbsFrame.stubs(:create!).raises(ActiveRecord::Deadlocked, 'Deadlock found when trying to get lock')
    post_apply(changes: [rename(1, 'Cannot print recipes', 'X')], layout: { nodes: LAYOUT, frames: { 'x1' => FRAME } })
    assert_response :success
    body = JSON.parse(response.body)
    assert_equal ['updated'], body['results'].map { |result| result['status'] }
    assert_equal({ 'status' => 'rejected', 'reason' => 'failed', 'error' => I18n.t('atto_wbs.errors.layout_failed') }, body['layout'])
    assert_equal [0, 0], [AttoWbsNode.count, AttoWbsFrame.count]
    assert_equal({ 'can_save' => true, 'frame_mark' => 0, 'nodes' => {}, 'frames' => [] }, body['data']['layout'])
    assert_equal 'X', Issue.find(1).subject
  end

  # Der Gegentest, der „ganz oder gar nicht“ erst belegt: Die Rahmen der Anfrage sind schon geschrieben,
  # dann scheitert das Speichern der Plätze endgültig. Auch von den Rahmen steht danach nichts in der
  # Datenbank. (Würden Rahmen und Plätze jedes für sich festgeschrieben, bliebe der Rahmen stehen – der
  # Test davor merkte das nicht, weil die Rahmen zuerst an der Reihe sind.)
  def test_apply_saves_nothing_of_the_frames_when_saving_the_nodes_fails_for_good
    Role.find(1).add_permission!(:edit_atto_wbs_layout)
    AttoWbs::Retry.stubs(:wait)
    written = nil
    failing = lambda do |_save, *|
      written ||= [AttoWbsFrame.count, AttoWbsFrameNode.count]
      raise ActiveRecord::LockWaitTimeout, 'Lock wait timeout exceeded'
    end
    replacing(AttoWbsNode, :save!, failing) do
      post_apply(changes: [rename(1, 'Cannot print recipes', 'X')], layout: { nodes: LAYOUT, frames: { 'x1' => FRAME } })
    end
    assert_response :success
    body = JSON.parse(response.body)
    assert_equal [1, 2], written # als die Plätze scheiterten, standen der Rahmen und seine Mitglieder schon da
    assert_equal ['updated'], body['results'].map { |result| result['status'] }
    assert_equal({ 'status' => 'rejected', 'reason' => 'failed', 'error' => I18n.t('atto_wbs.errors.layout_failed') }, body['layout'])
    assert_equal [0, 0, 0], [AttoWbsNode.count, AttoWbsFrame.count, AttoWbsFrameNode.count]
    assert_equal({ 'can_save' => true, 'frame_mark' => 0, 'nodes' => {}, 'frames' => [] }, body['data']['layout'])
    assert_equal 'X', Issue.find(1).subject
  end

  def test_the_reason_for_a_layout_that_could_not_be_saved_has_its_text_in_both_languages
    texts = %i[de en].map { |locale| I18n.t('atto_wbs.errors.layout_failed', locale: locale, default: '') }
    assert texts.all?(&:present?), texts.inspect
    assert_equal 2, texts.uniq.size
  end

  def test_apply_with_invalid_request_sends_no_data
    post_apply(changes: 'x')
    assert_response :unprocessable_entity
    assert_nil JSON.parse(response.body)['data']
  end

  def test_apply_keeps_empty_lists_and_nulls_of_the_request
    parent = Issue.generate!(project_id: 1)
    child = Issue.generate!(project_id: 1, parent_issue_id: parent.id)
    post_apply(changes: [
                 { op: 'update', id: child.id, base: { parent_id: parent.id }, attrs: { parent_id: nil } },
                 { op: 'delete', id: parent.id, base: { updated_on: parent.reload.updated_on.utc.iso8601, descendants: [], stamps: {} } }
               ])
    assert_equal %w[updated deleted], results.map { |r| r['status'] }
  end

  # Der Weg der Verlaufsmarke: Der Stand nennt sie, der Löschauftrag schickt sie zurück, und was jemand anderes
  # seither im Verlauf des Tickets hinterlassen hat – hier nur ein Kommentar –, hält das Löschen an. Die Antwort
  # bringt den neuen Stand mit seiner Marke: Wer danach „Meinen Wert durchsetzen“ wählt, löscht mit ihr.
  def test_apply_delete_with_the_journal_mark_of_the_loaded_data
    issue = Issue.generate!(project_id: 1)
    get :data, params: { project_id: 1 }
    seen = JSON.parse(response.body)
    row = seen['issues'].find { |item| item['id'] == issue.id }
    assert_equal Journal.maximum(:id), seen['journal_mark']
    change = lambda do |from|
      { op: 'delete', id: issue.id,
        base: { updated_on: row['updated_on'], descendants: [], stamps: {}, mark: from['journal_mark'], project_id: row['project_id'] } }
    end

    journal = Journal.create!(journalized: issue, user: User.find(3), notes: 'Bitte nicht löschen')
    assert_equal row['updated_on'], issue.reload.updated_on.utc.iso8601 # derselbe Stempel wie gesehen
    post_apply(changes: [change.call(seen)])
    assert_equal [%w[conflict changed]], results.map { |r| r.values_at('status', 'reason') }
    assert Issue.exists?(issue.id)

    fresh = JSON.parse(response.body)['data']
    assert_operator fresh['journal_mark'], :>=, journal.id
    post_apply(changes: [change.call(fresh)])
    assert_equal ['deleted'], results.map { |r| r['status'] }
    assert_not Issue.exists?(issue.id)
  end

  def test_apply_requires_view_permission
    Role.find(1).remove_permission!(:view_atto_wbs)
    post_apply(changes: [rename(1, 'Cannot print recipes', 'X')])
    assert_response :forbidden
    assert_equal 'Cannot print recipes', Issue.find(1).subject
  end

  def test_apply_without_session_answers_401
    @request.session.clear
    Project.find(1).update_column(:is_public, false)
    post_apply(changes: [rename(1, 'Cannot print recipes', 'X')])
    assert_response :unauthorized
    assert_equal 'Cannot print recipes', Issue.find(1).subject
  end

  def test_apply_rejects_non_array
    post_apply(changes: 'unsinn')
    assert_response 422
    assert JSON.parse(response.body)['error'].present?
  end

  def test_apply_rejects_missing_changes
    post_apply(anderes: [])
    assert_response 422
  end

  def test_apply_rejects_too_many_changes
    changes = [rename(1, 'Cannot print recipes', 'X')] + Array.new(1000) { { op: 'update', id: 0, base: {}, attrs: {} } }
    post_apply(changes: changes)
    assert_response 422
    assert_equal 'Cannot print recipes', Issue.find(1).subject
  end

  def test_apply_accepts_the_maximum_number_of_changes
    changes = [rename(1, 'Cannot print recipes', 'X')] + Array.new(999) { { op: 'unbekannt' } }
    post_apply(changes: changes)
    assert_response :success
    assert_equal 1000, results.size
    assert_equal 'X', Issue.find(1).subject
  end

  # Das Ansehen-Recht ist ein Lese-Recht und gilt auch in geschlossenen
  # Projekten. Daraus darf kein Schreibweg werden.
  def test_apply_on_closed_project_changes_nothing
    @project.close
    assert_no_difference ['Issue.count', 'Journal.count'] do
      post_apply(changes: [rename(1, 'Cannot print recipes', 'X'),
                           { op: 'create', key: 'n1', attrs: { project_id: 1, parent_id: nil, subject: 'Neu' } },
                           { op: 'delete', id: 2, base: { updated_on: Issue.find(2).updated_on.utc.iso8601, descendants: [], stamps: {} } }])
    end
    assert_response :success
    assert_equal %w[rejected rejected rejected], results.map { |r| r['status'] }
  end

  def test_apply_in_open_subproject_updates
    Project.find(3).enable_module!(:issue_tracking)
    post_apply(changes: [rename(5, 'Subproject issue', 'X')])
    assert_equal %w[updated], results.map { |r| r['status'] }
  end

  def test_apply_in_closed_subproject_is_rejected
    Project.find(3).enable_module!(:issue_tracking)
    Project.find(3).close
    post_apply(changes: [rename(5, 'Subproject issue', 'X')])
    assert_response :success
    assert_equal %w[rejected], results.map { |r| r['status'] }
    assert_equal 'Subproject issue', Issue.find(5).subject
  end

  def test_apply_as_anonymous_with_view_right_changes_nothing
    @request.session.clear
    Role.anonymous.add_permission!(:view_atto_wbs)
    assert_no_difference ['Issue.count', 'Journal.count'] do
      post_apply(changes: [rename(1, 'Cannot print recipes', 'X'),
                           { op: 'create', key: 'n1', attrs: { project_id: 1, parent_id: nil, subject: 'Neu' } }])
    end
    assert_response :success
    assert_equal %w[rejected rejected], results.map { |r| r['status'] }
  end

  def test_apply_with_view_right_only_changes_nothing
    role = Role.find(1)
    %i[add_issues edit_issues delete_issues].each { |permission| role.remove_permission!(permission) }
    assert_no_difference ['Issue.count', 'Journal.count'] do
      post_apply(changes: [rename(1, 'Cannot print recipes', 'X'),
                           { op: 'create', key: 'n1', attrs: { project_id: 1, parent_id: nil, subject: 'Neu' } },
                           { op: 'delete', id: 2, base: { updated_on: Issue.find(2).updated_on.utc.iso8601, descendants: [], stamps: {} } }])
    end
    assert_equal %w[rejected rejected rejected], results.map { |r| r['status'] }
  end

  # Fremde Plugins hängen sich über Redmines Hooks an das Speichern.
  class RecordingListener < Redmine::Hook::Listener
    cattr_accessor :seen

    def controller_issues_edit_after_save(context = {})
      self.class.seen = [context[:controller].class.name, context[:issue].id, context[:request].present?]
    end
  end

  def test_apply_calls_issue_hooks_with_this_controller
    RecordingListener.seen = nil
    post_apply(changes: [rename(1, 'Cannot print recipes', 'X')])
    assert_equal ['AttoWbsController', 1, true], RecordingListener.seen
  end

  def test_apply_answers_in_the_language_of_the_user
    User.find(2).update!(language: 'de')
    post_apply(changes: [{ op: 'unbekannt' }])
    assert_match(/fehlerhaft/, results.first['errors'].first)
  end

  # --- comment ---

  # Wie der Browser: JSON im Körper, Adresse ohne Format (sonst hielte Redmine
  # die Anfrage für einen API-Aufruf und sähe die Sitzung nicht an).
  def comment(body)
    @request.headers['CONTENT_TYPE'] = 'application/json'
    @request.headers['Accept'] = 'application/json'
    post :comment, params: { project_id: 1 }, body: body.is_a?(String) ? body : body.to_json
  end

  def test_comment_adds_a_journal_at_once
    before = Issue.find(1).updated_on
    assert_difference 'Journal.count', 1 do
      comment(id: 1, notes: "Erste Zeile\n\nzweite Zeile")
    end
    assert_response :success
    journal = Journal.order(:id).last
    assert_equal [1, 2, "Erste Zeile\n\nzweite Zeile", false],
                 [journal.journalized_id, journal.user_id, journal.notes, journal.private_notes]
    answer = JSON.parse(response.body)
    assert_equal 1, answer['issue']['id']
    assert_equal Issue.find(1).updated_on.utc.iso8601, answer['issue']['updated_on']
    assert_equal before.utc.iso8601, answer['issue']['previous_on']
    assert_operator Issue.find(1).updated_on, :>, before
    assert_equal journal.id, answer['journal']['id']
    assert_equal 'John Smith', answer['journal']['user']
    assert_includes answer['journal']['notes_html'], 'Erste Zeile'
    assert_equal [], answer['journal']['details']
  end

  def test_comment_is_not_cached_by_the_browser
    comment(id: 1, notes: 'x')
    assert_match(/no-store/, response.headers['Cache-Control'].to_s)
  end

  def test_comment_changes_nothing_else
    issue = Issue.find(1)
    comment(id: 1, notes: 'Nur ein Kommentar')
    after = Issue.find(1)
    assert_equal issue.attributes.except('updated_on', 'lock_version'), after.attributes.except('updated_on', 'lock_version')
    assert_empty Journal.order(:id).last.details
  end

  def test_empty_comment_is_refused_with_a_reason
    ['', "  \n\t "].each do |notes|
      assert_no_difference 'Journal.count' do
        comment(id: 1, notes: notes)
      end
      assert_response :unprocessable_entity
      assert JSON.parse(response.body)['error'].present?
    end
  end

  # Riss die Verbindung zur Datenbank genau beim Festschreiben, steht nicht fest, ob der Kommentar gespeichert ist. „Bitte
  # noch einmal“ legte ihn dann doppelt an: Die Antwort sagt, was der Fall ist.
  def test_comment_with_an_uncertain_outcome_says_so
    errors_logged
    commit_fails(ActiveRecord::ConnectionFailed.new('server closed the connection')) { comment(id: 1, notes: 'Ungewiss') }
    assert_response 500
    assert_equal({ 'error' => I18n.t('atto_wbs.errors.comment_uncertain') }, response.parsed_body)
  end

  def test_malformed_comment_is_refused
    [{ notes: 'x' }, { id: '1', notes: 'x' }, { id: 1 }, { id: 1, notes: 5 }, { id: 1, notes: ['x'] }, '[1]', '5', 'null'].each do |body|
      assert_no_difference 'Journal.count' do
        comment(body)
      end
      assert_response :unprocessable_entity, body.inspect
    end
  end

  # Kaputtes JSON weist Rails selbst ab (im Betrieb: 400), bevor die Aktion läuft.
  def test_comment_with_broken_json_never_reaches_the_action
    assert_no_difference 'Journal.count' do
      assert_raises(ActionDispatch::Http::Parameters::ParseError) { comment('{kaputt') }
    end
  end

  def test_comment_needs_the_permission_to_add_notes
    Role.find(1).remove_permission!(:add_issue_notes)
    assert_no_difference 'Journal.count' do
      comment(id: 1, notes: 'x')
    end
    assert_response :forbidden
    assert JSON.parse(response.body)['error'].present?
  end

  def test_comment_on_an_issue_outside_the_map_is_forbidden
    assert_no_difference 'Journal.count' do
      comment(id: 4, notes: 'x') # Projekt 2
    end
    assert_response :forbidden
  end

  def test_comment_on_an_invisible_issue_is_forbidden
    Issue.where(id: 14).update_all(author_id: 1) # privat und nicht von jsmith
    assert_no_difference 'Journal.count' do
      comment(id: 14, notes: 'x') # privat, Projekt 3
    end
    assert_response :forbidden
  end

  def test_comment_on_a_deleted_issue_answers_404
    comment(id: 999_999, notes: 'x')
    assert_response :not_found
    assert JSON.parse(response.body)['error'].present?
  end

  def test_comment_in_a_closed_project_is_forbidden
    @project.update_column(:status, Project::STATUS_CLOSED)
    assert_no_difference 'Journal.count' do
      comment(id: 1, notes: 'x')
    end
    assert_response :forbidden
  end

  def test_comment_without_session_answers_401
    @request.session.clear
    @request.headers['Accept'] = 'application/json'
    assert_no_difference 'Journal.count' do
      comment(id: 1, notes: 'x')
    end
    assert_response :unauthorized
  end

  def test_comment_requires_the_map_permission
    Role.find(1).remove_permission!(:view_atto_wbs)
    assert_no_difference 'Journal.count' do
      comment(id: 1, notes: 'x')
    end
    assert_response :forbidden
  end

  def test_comment_notifies_like_redmine
    ActionMailer::Base.deliveries.clear
    with_settings notified_events: %w[issue_updated issue_note_added] do
      comment(id: 1, notes: 'Bitte ansehen')
    end
    assert ActionMailer::Base.deliveries.any?
  end

  # --- Gespeicherte Abfragen als Filter (Etappe 5) ---

  def saved_query(attrs = {})
    IssueQuery.create!({ name: 'Offene Fehler', project: @project, user: User.find(1), visibility: IssueQuery::VISIBILITY_PUBLIC,
                         filters: { 'status_id' => { operator: 'o', values: [''] },
                                    'tracker_id' => { operator: '=', values: ['1'] } } }.merge(attrs))
  end

  def test_show_names_the_query_url
    get :show, params: { project_id: 1 }
    assert_select 'div#atto-wbs[data-query-url=?]', '/projects/ecookbook/atto_wbs/query'
  end

  def test_query_answers_with_the_matching_issues_of_the_map
    query = saved_query
    get :query, params: { project_id: 1, id: query.id }
    assert_response :success
    body = JSON.parse(response.body)
    assert_equal query.id, body['id']
    expected = AttoWbs::QueryFilter.new(@project, User.find(2)).ids(query.id).sort
    assert_not_empty expected
    assert_equal expected, body['ids'].sort
    assert_equal 'no-store', response.headers['Cache-Control']
  end

  def test_query_unknown_answers_404
    get :query, params: { project_id: 1, id: 999_999 }
    assert_response :not_found
    assert_kind_of String, JSON.parse(response.body)['error']
  end

  def test_query_without_id_answers_404
    get :query, params: { project_id: 1 }
    assert_response :not_found
    get :query, params: { project_id: 1, id: { a: 1 } }
    assert_response :not_found
  end

  def test_query_private_of_someone_else_answers_404
    query = saved_query(user: User.find(3), visibility: IssueQuery::VISIBILITY_PRIVATE)
    get :query, params: { project_id: 1, id: query.id }
    assert_response :not_found
  end

  def test_query_of_another_project_answers_404
    query = saved_query(project: Project.find(2))
    get :query, params: { project_id: 1, id: query.id }
    assert_response :not_found
  end

  def test_query_that_cannot_be_evaluated_answers_422
    query = saved_query
    query.update_column(:filters, { 'start_date' => { operator: '=', values: ['kein Datum'] } })
    get :query, params: { project_id: 1, id: query.id }
    assert_response :unprocessable_entity
    assert_kind_of String, JSON.parse(response.body)['error']
  end

  def test_query_requires_permission
    Role.find(1).remove_permission!(:view_atto_wbs)
    get :query, params: { project_id: 1, id: saved_query.id }
    assert_response :forbidden
  end

  def test_query_without_session_answers_401
    @request.session[:user_id] = nil
    with_settings login_required: '1' do
      get :query, params: { project_id: 1, id: saved_query.id }, xhr: true
    end
    assert_response :unauthorized
  end
end
