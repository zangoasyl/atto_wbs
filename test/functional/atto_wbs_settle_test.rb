# frozen_string_literal: true

require File.expand_path('../test_helper', __dir__)

# Die Kennung eines Speicherns (save) und das Nachsehen unter ihr (POST settle), so wie der Browser beides
# benutzt. Was mit zwei Verbindungen zugleich geschieht, prüfen save_log_test.rb und atto_wbs_concurrency_test.rb.
class AttoWbsSettleTest < Redmine::ControllerTest
  include AttoWbsTestHelper

  tests AttoWbsController

  SAVE = '0b6f3c0e-7d0f-4a52-9a53-2f8d6f0f5a11'
  LAYOUT = { 'i1' => { 'parent' => 'p1', 'pos' => [50, 20], 'side' => nil, 'rank' => nil } }.freeze
  FRAME = { 'label' => 'Phase 1', 'color' => 'blue', 'kind' => 'nodes', 'nodes' => %w[i1 i2] }.freeze

  def setup
    saves_noted_since(1.year.ago)
    Project.find(1).enable_module!(:atto_wbs)
    Role.find(1).add_permission!(:view_atto_wbs, :edit_atto_wbs_layout)
    @request.session[:user_id] = 2 # jsmith, Manager in Projekt 1
    @request.headers['CONTENT_TYPE'] = 'application/json'
    @request.headers['Accept'] = 'application/json'
  end

  # Die Karte findet die Adresse neben der von apply.
  def test_show_has_settle_url
    @request.headers['Accept'] = 'text/html'
    get :show, params: { project_id: 1 }
    assert_select 'div#atto-wbs[data-settle-url=?]', '/projects/ecookbook/atto_wbs/settle'
  end

  # Der Weg, für den es settle gibt: Das Speichern kam an, seine Antwort nicht. Nachgesehen kommt dieselbe Antwort
  # samt den Nummern der neuen Tickets und Rahmen – und der Stand von jetzt.
  def test_settle_repeats_the_answer_of_a_finished_save
    post_apply(save: SAVE, changes: [rename, create], layout: { nodes: LAYOUT, frames: { 'x1' => FRAME } })
    assert_response :success
    saved = body
    assert_equal %w[updated created], saved['results'].pluck('status')

    post_settle
    assert_response :success
    assert_equal 'application/json', response.media_type
    assert_equal 'no-store', response.headers['Cache-Control']
    assert_equal %w[answer data state], body.keys.sort
    assert_equal ['done', saved.slice('results', 'layout')], body.values_at('state', 'answer')
    assert_equal %w[layout results], body['answer'].keys.sort
    assert_equal 'p1', body['data']['root']
    assert_includes body['data']['issues'].pluck('subject'), 'Neu von der Karte'
  end

  def test_settle_after_a_save_without_layout_answers_layout_null
    post_apply(save: SAVE, changes: [rename])
    assert_not body.key?('layout')
    post_settle
    assert_equal [['updated'], nil], [body['answer']['results'].pluck('status'), body['answer'].fetch('layout')]
  end

  # Das Nachsehen überholt das Speichern: Kommt es danach doch noch an, wird nichts davon angewandt.
  def test_a_save_that_arrives_after_settle_is_refused
    post_settle
    assert_response :success
    assert_equal %w[data state], body.keys.sort
    assert_equal ['void', 'p1'], [body['state'], body['data']['root']]

    assert_no_difference ['Issue.count', 'Journal.count', 'AttoWbsNode.count', 'AttoWbsFrame.count'] do
      post_apply(save: SAVE, changes: [rename, create], layout: { nodes: LAYOUT, frames: { 'x1' => FRAME } })
    end
    assert_response 409
    assert_equal 'no-store', response.headers['Cache-Control']
    assert_equal({ 'error' => I18n.t('atto_wbs.errors.save_superseded'), 'reason' => 'superseded' }, body)
    assert_equal 'Cannot print recipes', Issue.find(1).subject
  end

  # Die Karte nennt, von welchem Stand aus sie gesendet hat (sent: dessen now). Liegt das vor der Zeit, seit der der
  # Server Buch führt, weiß er von dem Speichern nichts – und sagt das, statt „nichts gespeichert“ zu behaupten.
  # Ausgeführt wird es trotzdem nicht mehr.
  def test_settle_with_the_time_of_the_state_that_was_sent_from
    saves_noted_since(3.days.ago)
    stamp = ->(time) { time.utc.iso8601 }
    { stamp.call(2.days.ago) => 'void', stamp.call(4.days.ago) => 'unknown', 'gestern' => 'unknown', nil => 'unknown', 17 => 'unknown',
      [] => 'unknown' }.each_with_index do |(sent, state), n|
      token = format('gesendet-%016d', n)
      post_settle(save: token, sent: sent)
      assert_response :success
      assert_equal [state, 'p1'], [body['state'], body['data']['root']], sent.inspect
      assert_no_difference('Issue.count') { post_apply(save: token, changes: [create]) }
      assert_equal [409, 'superseded'], [response.status, body['reason']]
    end
    # Ohne sent gilt der älteste Stand, bei dem die Karte „nichts gespeichert“ noch glaubt (14 Tage).
    post_settle(save: 'ohne-sent-0000000001')
    assert_equal 'unknown', body['state']
    saves_noted_since(15.days.ago)
    post_settle(save: 'ohne-sent-0000000002')
    assert_equal 'void', body['state']
  end

  # Den Stand, den ein now nennt, liefert der Server selbst: Genau dieses Format nimmt settle.
  def test_settle_takes_the_now_of_the_state
    get :data, params: { project_id: 1 }
    post_settle(sent: body['now'])
    assert_equal 'void', body['state']
  end

  # Dieselbe Anfrage kommt zweimal an (ein Verteiler schickt sie noch einmal): Angewandt wird sie einmal.
  def test_the_same_save_is_applied_only_once
    post_apply(save: SAVE, changes: [create])
    assert_response :success
    assert_no_difference('Issue.count') { post_apply(save: SAVE, changes: [create]) }
    assert_response 409
    assert_equal({ 'error' => I18n.t('atto_wbs.errors.save_duplicate'), 'reason' => 'duplicate' }, body)
  end

  # Ein Fehler 500 mitten im Speichern: Beim Nachsehen heißt es „unbekannt“, nicht für immer „läuft noch“. Der Browser misst am Stand.
  def test_settle_is_unknown_after_a_save_that_failed_midway
    AttoWbs::LayoutSave.any_instance.stubs(:call).raises(RuntimeError, 'mittendrin gescheitert')
    assert_raises(RuntimeError) { post_apply(save: SAVE, changes: [rename], layout: { nodes: LAYOUT }) }
    post_settle
    assert_response :success
    assert_equal [%w[data state], 'unknown'], [body.keys.sort, body['state']]
    assert_equal 'Drucken geht nicht', body['data']['issues'].find { |issue| issue['id'] == 1 }['subject']
  end

  # Ist das Speichern abgebrochen, misst die Karte am Stand, was ankam. Ein neues Ticket, das inzwischen jemand erledigt
  # hat, führt eine Karte über der Ladegrenze aber nicht mehr – sie legte es noch einmal an. Darum nennt die Antwort die
  # Tickets, die diese Person seit dem Stand angelegt hat, von dem aus sie gesendet hat (issue_mark), ob die Karte sie lädt oder nicht.
  def test_settle_names_the_issues_made_since_when_the_save_was_aborted
    mark = AttoWbs::TreeBuilder.new(Project.find(1), User.find(2)).call[:issue_mark]
    assert_equal Issue.maximum(:id), mark

    AttoWbs::LayoutStore.any_instance.stubs(:put).raises(NoMemoryError, 'abgeschossen')
    assert_raises(NoMemoryError) { post_apply(save: SAVE, changes: [create], layout: { nodes: LAYOUT }) }
    made = Issue.find_by!(subject: 'Neu von der Karte')
    made.update!(status: IssueStatus.where(is_closed: true).first)
    foreign = Issue.generate!(project_id: 1, subject: 'Fremd', author_id: 3)
    with_settings(plugin_atto_wbs: { 'max_issues' => '3' }) do
      post :settle, params: { project_id: 1 }, body: { save: SAVE, issue_mark: mark }.to_json
    end
    assert_equal 'unknown', body['state']
    assert_not_includes body['data']['issues'].pluck('id'), made.id, 'die Karte lädt das erledigte Ticket doch'
    assert_equal [made.id], body['made'].pluck('id')
    assert_equal ['Neu von der Karte', 2], body['made'].first.values_at('subject', 'author_id')
    assert_operator foreign.id, :>, mark
  end

  # Nur nach einem Abbruch, und nur für eine brauchbare Marke. Ein Bündel, das sie nicht kennt, bekommt die alte Antwort.
  def test_settle_names_made_issues_only_when_asked_after_an_abort
    post :settle, params: { project_id: 1 }, body: { save: SAVE, issue_mark: 0 }.to_json
    assert_equal %w[data state], body.keys.sort # void
    AttoWbsSave.noted.update_all(state: 'aborted')
    [nil, '7', -1, 1.5, [], 10**30].each do |mark|
      post :settle, params: { project_id: 1 }, body: { save: SAVE, issue_mark: mark }.to_json
      assert_response :success, mark.inspect
      assert_equal %w[data state], body.keys.sort, mark.inspect
    end
  end

  # Hat sich im selben Browser jemand anderes angemeldet, zählt auch, was die sendende Person angelegt hat – soweit die
  # jetzt angemeldete es sehen darf.
  def test_settle_names_what_the_sender_made_to_the_person_logged_in_now
    mark = Issue.maximum(:id)
    AttoWbsSave.create!(project_id: 1, user_id: 3, token: SAVE, state: 'aborted', begun_at: Time.now.to_i, alive_at: Time.now.to_i)
    ids = [['Vom Absender', 3], ['Eigenes', 2]].map { |subject, author| Issue.generate!(project_id: 1, subject: subject, author_id: author).id }
    Issue.generate!(project_id: 1, subject: 'Dritte', author_id: 1)
    Issue.generate!(project_id: 1, subject: 'Privat', author_id: 3, is_private: true)
    Role.where(id: 1).update_all(issues_visibility: 'default')
    post :settle, params: { project_id: 1 }, body: { save: SAVE, issue_mark: mark }.to_json
    assert_equal ids, body['made'].pluck('id')
  end

  # Scheitert erst das Lesen des neuen Stands, ist alles gespeichert – und settle weiß es.
  def test_settle_is_done_when_only_reading_the_new_state_failed
    AttoWbs::TreeBuilder.any_instance.stubs(:call).raises(RuntimeError, 'Stand nicht lesbar')
    assert_raises(RuntimeError) { post_apply(save: SAVE, changes: [rename]) }
    AttoWbs::TreeBuilder.any_instance.unstub(:call)
    post_settle
    assert_equal ['done', ['updated']], [body['state'], body['answer']['results'].pluck('status')]
  end

  # Ohne Kennung sendet nur eine Seite, die seit einer Fassung bis 1.1.2 offen ist. Sie weiß nicht, ob ein anderer Tab ihre
  # Änderungen schon übernommen hat: Es wird nichts angewandt, und sie erfährt, dass sie neu zu laden ist.
  def test_a_page_that_names_no_token_is_asked_to_reload_and_nothing_is_applied
    assert_no_difference ['Issue.count', 'Journal.count', 'AttoWbsNode.count', 'AttoWbsFrame.count'] do
      post_apply(changes: [rename, create], layout: { nodes: LAYOUT, frames: { 'x1' => FRAME } })
    end
    assert_response 422 # die Fassungen bis 1.1.2 zeigen dazu den Text und behalten ihre Änderungen
    assert_equal({ 'error' => I18n.t('atto_wbs.errors.outdated_save') }, body)
    assert_equal ['Cannot print recipes', 0], [Issue.find(1).subject, AttoWbsSave.noted.count]
  end

  def test_an_unusable_token_is_refused_and_nothing_is_applied
    ['zu-kurz', 'a' * 65, 'mit Leerzeichen 1234567', nil, 42, [SAVE], { 'a' => SAVE }].each do |save|
      post_apply(save: save, changes: [rename])
      assert_response 422, save.inspect
      assert_includes body['error'], '1000'
      post_settle(save: save)
      assert_response 422, save.inspect
      assert_equal I18n.t('atto_wbs.errors.invalid_settle'), body['error']
    end
    assert_equal ['Cannot print recipes', 0], [Issue.find(1).subject, AttoWbsSave.noted.count]
  end

  def test_settle_refuses_a_body_that_names_no_save
    ['[]', '{}', '"text"', '7'].each do |raw|
      post :settle, params: { project_id: 1 }, body: raw
      assert_response 422, raw.inspect
    end
  end

  # Eine Anfrage, die der Server als fehlerhaft ablehnt, hat nicht begonnen.
  def test_settle_after_a_malformed_save_is_void
    post_apply(save: SAVE, changes: 'keine Liste')
    assert_response 422
    post_settle
    assert_equal 'void', body['state']
  end

  # --- Rechte: wie apply ---

  def test_settle_requires_the_view_permission
    Role.find(1).remove_permission!(:view_atto_wbs)
    post_settle
    assert_response :forbidden
    assert_equal 0, AttoWbsSave.noted.count
  end

  def test_settle_without_session_answers_401
    @request.session.clear
    post_settle
    assert_response :unauthorized
    assert_equal 0, AttoWbsSave.noted.count
  end

  # In einem geschlossenen Projekt antwortet apply (und lehnt je Änderung ab) – also auch settle.
  def test_settle_answers_in_a_closed_project
    Project.find(1).close
    post_apply(save: SAVE, changes: [rename])
    assert_response :success
    post_settle
    assert_equal ['done', ['rejected']], [body['state'], body['answer']['results'].pluck('status')]
  end

  # Gäste dürfen die Karte sehen, wo das Recht dazu besteht. Sie teilen sich eine Nummer; auseinandergehalten
  # werden sie durch die Kennung.
  def test_guests_settle_their_own_save
    Role.anonymous.add_permission!(:view_atto_wbs, :add_issues)
    @request.session.clear
    post_apply(save: SAVE, changes: [create])
    assert_equal ['created'], body['results'].pluck('status')
    post_settle
    assert_equal ['done', ['created']], [body['state'], body['answer']['results'].pluck('status')]
    post_settle(save: SAVE.reverse)
    assert_equal 'void', body['state']
  end

  # Aufgeräumt wird nach einem Speichern mit Kennung.
  def test_a_save_sweeps_old_rows
    old = Time.now.to_i - AttoWbs::SaveLog::KEEP.to_i - 1
    AttoWbsSave.create!(project_id: 1, user_id: 2, token: 'a' * 16, state: 'done', begun_at: old, answer: '{}')
    AttoWbsSave.create!(project_id: 1, user_id: 2, token: 'b' * 16, state: 'done', begun_at: old + 60, answer: '{}')
    post_apply(save: SAVE, changes: [])
    assert_equal [SAVE, 'b' * 16], AttoWbsSave.noted.order(:token).pluck(:token)
  end

  # Das alte Nachsehen (GET data?settle=1) bleibt, wie es ist: Es legt nichts an und erklärt nichts für ungültig.
  def test_data_with_settle_leaves_no_row
    get :data, params: { project_id: 1, settle: '1' }
    assert_equal 'p1', body['root']
    assert_equal 0, AttoWbsSave.noted.count
  end

  private

  def post_apply(**body)
    post :apply, params: { project_id: 1 }.merge(body)
  end

  def post_settle(save: SAVE, **sent)
    post :settle, params: { project_id: 1, save: save }.merge(sent)
  end

  def body
    JSON.parse(response.body)
  end

  def rename
    { op: 'update', id: 1, base: { subject: 'Cannot print recipes' }, attrs: { subject: 'Drucken geht nicht' } }
  end

  def create
    { op: 'create', key: 'n1', attrs: { project_id: 1, tracker_id: 1, subject: 'Neu von der Karte' } }
  end
end
