# frozen_string_literal: true

require File.expand_path('../test_helper', __dir__)

# Was der Controller antwortet, während eine zweite, echte Verbindung zur Datenbank etwas festhält.
# Diese Tests laufen nicht in einer Transaktion (siehe AttoWbsSecondConnection).
class AttoWbsConcurrencyTest < Redmine::ControllerTest
  include AttoWbsSecondConnection

  tests AttoWbsController
  self.use_transactional_tests = false

  LAYOUT = { 'i1' => { 'parent' => 'p1', 'pos' => [50, 20], 'side' => nil, 'rank' => nil } }.freeze
  FRAME = { 'label' => 'Phase 1', 'color' => 'blue', 'kind' => 'nodes', 'nodes' => %w[i1 i2] }.freeze

  def setup
    # Auch vorher: Ein abgebrochener Lauf hinterlässt festgeschriebene Zeilen.
    [AttoWbsNode, AttoWbsFrameNode, AttoWbsFrame, AttoWbsSave].each(&:delete_all)
    Project.find(1).enable_module!(:atto_wbs)
    Role.find(1).add_permission!(:view_atto_wbs, :edit_atto_wbs_layout)
    @request.session[:user_id] = 2 # jsmith, Manager in Projekt 1
  end

  def teardown
    [AttoWbsNode, AttoWbsFrameNode, AttoWbsFrame, AttoWbsSave].each(&:delete_all)
  end

  # Jemand hält die Zeile eines Rahmens fest – ein Speichern, das hängt. Die eigene Anfrage ändert Plätze
  # und diesen Rahmen; ihr Warten auf die Sperre läuft ab, und das wird nicht wiederholt. Dann ist von der
  # Anordnung dieser Anfrage nichts gespeichert, auch die Plätze nicht, und die Antwort sagt genau das.
  def test_apply_saves_nothing_of_the_layout_when_a_locked_frame_makes_the_save_fail
    frame = AttoWbsFrame.create!(label: 'Alt', color: 'blue', kind: 'nodes', updated_on: Time.current)
    AttoWbsFrameNode.create!(frame_id: frame.id, kind: 'issue', ref_id: 1)
    with_short_lock_wait do
      while_another_connection_holds(row(frame)) do
        post_apply(changes: [], layout: { nodes: LAYOUT, frames: { "f#{frame.id}" => FRAME.merge('label' => 'Neu') } })
      end
    end
    assert_response :success
    body = JSON.parse(response.body)
    assert_equal %w[rejected failed], body['layout'].values_at('status', 'reason')
    assert_equal I18n.t('atto_wbs.errors.layout_failed'), body['layout']['error']
    assert_equal 0, AttoWbsNode.count
    assert_equal 'Alt', frame.reload.label
    assert_equal({}, body['data']['layout']['nodes'])
  end

  # Der Gegentest dazu, der „ganz oder gar nicht“ erst belegt: Jemand hält die Zeile eines Knotens fest.
  # Die eigene Anfrage legt einen Rahmen an – er ist schon geschrieben – und ändert dann den Platz dieses
  # Knotens; ihr Warten läuft ab. Auch der neue Rahmen steht danach nicht in der Datenbank. (Würden
  # Rahmen und Plätze jedes für sich festgeschrieben, bliebe er stehen.)
  def test_apply_saves_nothing_of_the_frames_when_a_locked_node_makes_the_save_fail
    node = AttoWbsNode.create!(kind: 'issue', ref_id: 1, parent_key: 'p1', along: 1, dy: 2, updated_on: Time.current)
    with_short_lock_wait do
      while_another_connection_holds(row(node)) do
        post_apply(changes: [], layout: { nodes: LAYOUT, frames: { 'x1' => FRAME } })
      end
    end
    assert_response :success
    body = JSON.parse(response.body)
    assert_equal %w[rejected failed], body['layout'].values_at('status', 'reason')
    assert_equal [0, 0], [AttoWbsFrame.count, AttoWbsFrameNode.count]
    assert_equal [1, 2], [node.reload.along.to_i, node.dy.to_i]
    assert_equal [], body['data']['layout']['frames']
  end

  # --- „Der Server arbeitet noch“ (data?settle=1) ---

  # Die Karte sieht nach einem Speichern mit offenem Ausgang nach (settle=1). Läuft dabei noch ein apply
  # derselben Person in diesem Projekt, bekommt sie statt eines halb angewandten Stands die Auskunft
  # „arbeitet noch“ – und danach wieder den Stand.
  def test_data_with_settle_answers_busy_while_an_apply_of_the_same_person_runs_in_this_project
    while_an_apply_runs(Project.find(1), User.find(2)) do
      get :data, params: { project_id: 1, settle: '1' }
      assert_response :success
      assert_equal 'application/json', response.media_type
      assert_equal 'no-store', response.headers['Cache-Control']
      assert_equal({ 'busy' => true }, JSON.parse(response.body))

      # Ohne settle=1 bleibt alles wie bisher: Der Stand kommt, auch während gearbeitet wird.
      [{}, { settle: '0' }, { settle: 'true' }].each do |extra|
        get :data, params: { project_id: 1 }.merge(extra)
        assert_equal ['p1', false], [JSON.parse(response.body)['root'], JSON.parse(response.body).key?('busy')], extra.inspect
      end
    end
    get :data, params: { project_id: 1, settle: '1' }
    assert_response :success
    assert_equal 'no-store', response.headers['Cache-Control']
    data = JSON.parse(response.body)
    assert_equal ['p1', false], [data['root'], data.key?('busy')]
  end

  # „Arbeitet noch“ gilt je Person und Projekt: Der apply einer anderen Person oder in einem anderen
  # Projekt hält das eigene Nachsehen nicht auf.
  def test_data_with_settle_is_not_busy_for_another_person_or_another_project
    Project.find(2).enable_module!(:atto_wbs)
    Role.find(2).add_permission!(:view_atto_wbs)
    while_an_apply_runs(Project.find(1), User.find(2)) do
      get :data, params: { project_id: 2, settle: '1' } # jsmith in einem anderen Projekt
      assert_equal 'p2', JSON.parse(response.body)['root']
      @request.session[:user_id] = 3 # dlopper im selben Projekt
      get :data, params: { project_id: 1, settle: '1' }
      assert_equal 'p1', JSON.parse(response.body)['root']
    end
  end

  # apply selbst hält fest, dass es läuft: während es die Tickets ändert und während es die Anordnung
  # speichert – bis zu seinem Ende, auch wenn es scheitert. Beim Lesen des neuen Stands für die Antwort
  # ist alles gespeichert; das gilt nicht mehr als „arbeitet noch“.
  def test_apply_counts_as_running_until_it_ends_with_or_without_an_error
    seen = {}
    running = -> { AttoWbs::ApplyLock.held?(Project.find(1), User.find(2)) }
    probe = lambda do |step|
      lambda do |*|
        on_another_connection { seen[step] = running.call }
        true
      end
    end
    AttoWbs::ChangeApplier.any_instance.stubs(:call).with(&probe.call(:changes)).returns([])
    AttoWbs::LayoutSave.any_instance.stubs(:call).with(&probe.call(:layout)).returns({ status: 'saved', saved: 0, rejected: {} })
    AttoWbs::TreeBuilder.any_instance.stubs(:call).with(&probe.call(:data)).returns({ root: 'p1' })
    post_apply(changes: [], layout: { nodes: {} })
    assert_response :success
    assert_equal({ 'results' => [], 'layout' => { 'status' => 'saved', 'saved' => 0, 'rejected' => {} }, 'data' => { 'root' => 'p1' } },
                 JSON.parse(response.body))
    assert_equal [{ changes: true, layout: true, data: false }, false], [seen, running.call]

    seen.clear
    AttoWbs::LayoutSave.any_instance.stubs(:call).with(&probe.call(:layout)).raises(RuntimeError, 'mittendrin gescheitert')
    assert_raises(RuntimeError) { post_apply(changes: [], layout: { nodes: {} }) }
    assert_equal({ changes: true, layout: true }, seen)
    # Nach einem Fehler wird die Verbindung geschlossen, und die Sperre geht mit ihr – einen Augenblick später.
    100.times { running.call ? sleep(0.05) : break }
    assert_not running.call
  end

  # Wer nicht angemeldet ist, bekommt 401 – auch beim Nachsehen; „arbeitet noch“ gibt es für ihn nicht.
  def test_data_with_settle_still_needs_a_login
    @request.session[:user_id] = nil
    while_an_apply_runs(Project.find(1), User.find(2)) do
      get :data, params: { project_id: 1, settle: '1' }, format: :json
      assert_response :unauthorized
    end
  end

  # --- Nachsehen unter der Kennung (POST settle) ---

  # Während das Speichern läuft, sagt settle „läuft noch“ – ohne Stand, der wäre halb angewandt. Danach kommt die
  # Antwort, die der Browser bekommen hätte.
  def test_settle_is_busy_while_the_save_runs_and_then_repeats_its_answer
    token = 'a1b2c3d4-0000-4000-8000-000000000001'
    log = -> { AttoWbs::SaveLog.new(Project.find(1), User.find(2), token) }
    ready = Queue.new
    finish = Queue.new
    worker = Thread.new do
      AttoWbs::ApplyLock.hold(Project.find(1), User.find(2)) do |place|
        log.call.once(place) do
          ready << :running
          finish.pop(timeout: HOLD)
          { results: [] }
        end
      end
    end
    assert_equal :running, ready.pop(timeout: WAIT)
    post_settle(token)
    assert_response :success
    assert_equal 'no-store', response.headers['Cache-Control']
    assert_equal({ 'state' => 'busy' }, JSON.parse(response.body))
    finish << :go
    worker.join(WAIT)
    post_settle(token)
    assert_equal ['done', { 'results' => [], 'layout' => nil }], JSON.parse(response.body).values_at('state', 'answer')
  ensure
    finish << :go
    worker&.join
  end

  # Wie der Controller ein Speichern mit Kennung ausführt: Beim Ändern der Tickets steht die Zeile schon da und
  # ist für andere zu sehen; beim Lesen des neuen Stands steht die Antwort darin.
  def test_apply_notes_its_begin_before_and_its_answer_after_the_changes
    seen = {}
    probe = lambda do |step|
      lambda do |*|
        on_another_connection { seen[step] = AttoWbsSave.pluck(:state) }
        true
      end
    end
    AttoWbs::ChangeApplier.any_instance.stubs(:call).with(&probe.call(:changes)).returns([])
    AttoWbs::TreeBuilder.any_instance.stubs(:call).with(&probe.call(:data)).returns({ root: 'p1' })
    post_apply(save: 'a1b2c3d4-0000-4000-8000-000000000002', changes: [])
    assert_response :success
    assert_equal({ changes: ['started'], data: ['done'] }, seen)
  end

  private

  def post_settle(token)
    @request.headers['CONTENT_TYPE'] = 'application/json'
    @request.headers['Accept'] = 'application/json'
    post :settle, params: { project_id: 1, save: token }
  end

  # Führt den Block aus, während auf einer zweiten Verbindung ein apply dieser Person in diesem Projekt läuft.
  def while_an_apply_runs(project, user)
    ready = Queue.new
    finish = Queue.new
    worker = Thread.new do
      AttoWbs::ApplyLock.hold(project, user) do
        ready << :running
        finish.pop(timeout: HOLD)
      end
    rescue StandardError => e
      ready << e
    end
    state = ready.pop(timeout: WAIT)
    raise state if state.is_a?(Exception)
    raise 'Der apply kam nicht in Gang' if state.nil?

    yield
  ensure
    finish << :go
    worker&.join
  end

  def post_apply(project: 1, **body)
    @request.headers['CONTENT_TYPE'] = 'application/json'
    @request.headers['Accept'] = 'application/json'
    post :apply, params: { project_id: project, save: SecureRandom.uuid }.merge(body)
  end

  # Lässt die eigene Verbindung für die Dauer des Blocks nur kurz auf eine fremde Sperre warten (auf
  # PostgreSQL wartete sie sonst ohne Ende, auf MySQL/MariaDB 50 s): Danach meldet die Datenbank, dass die
  # Wartezeit abgelaufen ist – ein Fehler, den das Speichern nicht wiederholt.
  def with_short_lock_wait
    connection = ActiveRecord::Base.lease_connection
    mysql = connection.adapter_name.match?(/mysql|trilogy/i)
    connection.execute(mysql ? 'SET SESSION innodb_lock_wait_timeout = 1' : "SET lock_timeout = '500ms'")
    yield
  ensure
    connection.execute(mysql ? 'SET SESSION innodb_lock_wait_timeout = DEFAULT' : 'SET lock_timeout = DEFAULT')
  end
end
