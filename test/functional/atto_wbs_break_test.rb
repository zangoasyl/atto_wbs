# frozen_string_literal: true

require File.expand_path('../test_helper', __dir__)

# Ein Speichern, dessen Verbindung zur Datenbank mittendrin reißt: Rails baut sie neu auf, und es liefe weiter –
# aber die Sperre, an der das Nachsehen „läuft noch“ erkennt, ist mit der alten Sitzung gegangen. Wer dann
# nachsieht, misst am Stand und sendet den Rest noch einmal. Darum gilt: Ist das Nachsehen zu „abgebrochen“
# gekommen, ändert dieses Speichern nichts mehr. Die Sitzung beendet hier wirklich die Datenbank.
class AttoWbsBreakTest < Redmine::ControllerTest
  include AttoWbsTestHelper
  include AttoWbsSecondConnection

  tests AttoWbsController
  self.use_transactional_tests = false

  SAVE = 'a1b2c3d4-0000-4000-8000-0000000000ff'
  LAYOUT = { 'i1' => { 'parent' => 'p1', 'pos' => [50, 20], 'side' => nil, 'rank' => nil } }.freeze

  def setup
    cleanup
    saves_noted_since(60.days.ago)
    @project = Project.find(1)
    @project.enable_module!(:atto_wbs)
    @jsmith = User.find(2)
    Role.find(1).add_permission!(:view_atto_wbs, :edit_atto_wbs_layout)
    @request.session[:user_id] = @jsmith.id
    @request.headers['CONTENT_TYPE'] = 'application/json'
    @request.headers['Accept'] = 'application/json'
  end

  def teardown
    cleanup
    pool = ActiveRecord::Base.connection_pool
    pool.release_connection
    pool.connections.each { |connection| connection.throw_away! unless connection.in_use? }
  end

  # Zwischen zwei Änderungen: Das erste Ticket ist angelegt, dann reißt die Verbindung, und jemand sieht nach.
  def test_nothing_more_is_saved_after_the_check_said_unknown_between_two_changes
    seen = nil
    before_change(2) do
      kill_own_session
      seen = from_elsewhere
    end
    assert_equal ['unknown', 1], seen
    assert_given_up
    assert_equal [1, 'unknown'], [tickets, settle]
  end

  # Mitten in einer Änderung: Die Datenbank nimmt sie zurück; keine weitere kommt dazu.
  def test_nothing_more_is_saved_after_the_check_said_unknown_inside_a_change
    seen = nil
    saves = 0
    hook = lambda do |save, *args|
      result = save.call(*args)
      if (saves += 1) == 1
        kill_own_session
        seen = from_elsewhere
      end
      result
    end
    replacing(AttoWbs::ChangeApplier, :save_with_hooks, hook) { post_apply }
    assert_equal ['unknown', 0], seen
    assert_given_up
    assert_equal [0, 'unknown'], [tickets, settle]
  end

  # Zwischen Sperre und Zeile: Die Zeile entsteht auf einer Sitzung, die die Sperre nicht hält.
  def test_nothing_is_saved_after_the_check_said_unknown_when_the_lock_was_lost_before_the_row
    seen = nil
    lose_lock = lambda do |once, *args, &block|
      kill_own_session
      once.call(*args, &block)
    end
    replacing(AttoWbs::SaveLog, :once, lose_lock) do
      before_change(1) { seen = from_elsewhere }
    end
    assert_equal ['unknown', 0], seen
    assert_given_up
    assert_equal 0, tickets
  end

  # Die Zeile selbst geht verloren (ein Ausfall nimmt die letzten Festschreibungen mit, ein Replikat übernimmt):
  # settle weiß von nichts und erklärt die Kennung für ungültig. Auch dann ist Schluss.
  def test_nothing_more_is_saved_after_the_row_was_lost
    seen = nil
    before_change(1) do
      on_another_connection { AttoWbsSave.where(token: SAVE).delete_all }
      kill_own_session
      seen = from_elsewhere
    end
    assert_equal ['void', 0], seen
    assert_given_up
    assert_equal [0, 'void'], [tickets, settle]
  end

  # Die Anordnung prüft ebenso, bevor sie schreibt.
  def test_the_layout_is_not_saved_after_the_check_said_unknown
    seen = nil
    hook = lambda do |call, *args|
      kill_own_session
      seen = from_elsewhere
      call.call(*args)
    end
    replacing(AttoWbs::LayoutSave, :call, hook) { post_apply(layout: { nodes: LAYOUT, frames: {} }) }
    assert_equal ['unknown', 3], seen
    assert_given_up
    assert_equal [3, 0], [tickets, AttoWbsNode.count]
  end

  # Wo es keine Sperre gibt, zählt das letzte Lebenszeichen. Ist es zu alt, gilt das Speichern als abgebrochen –
  # und läuft es doch noch, endet es.
  def test_a_save_that_was_taken_for_dead_without_a_lock_stops
    AttoWbs::ApplyLock.stubs(:lock_for).returns(nil)
    seen = nil
    before_change(2) do
      on_another_connection { AttoWbsSave.where(token: SAVE).update_all(alive_at: Time.now.to_i - AttoWbs::SaveLog::PATIENCE.to_i - 1) }
      seen = from_elsewhere
    end
    assert_equal ['unknown', 1], seen
    assert_given_up
    assert_equal 1, tickets
  end

  # Der Gegentest: Reißt die Verbindung, und niemand sieht nach, läuft das Speichern zu Ende wie bisher.
  def test_a_break_alone_does_not_stop_the_save
    before_change(2) { kill_own_session }
    assert_response :success
    assert_equal %w[created created created], JSON.parse(response.body)['results'].pluck('status')
    assert_equal [3, 'done'], [tickets, settle]
  end

  private

  def cleanup
    [AttoWbsSave, AttoWbsNode, AttoWbsFrameNode, AttoWbsFrame].each(&:delete_all)
    ids = Issue.where('subject LIKE ?', 'Abriss %').pluck(:id)
    Journal.where(journalized_type: 'Issue', journalized_id: ids).delete_all
    Issue.where(id: ids).delete_all
  end

  # Speichert drei neue Tickets und führt den Block unmittelbar vor der Änderung number aus.
  def before_change(number)
    count = 0
    hook = lambda do |guarded, change, &block|
      yield if (count += 1) == number
      guarded.call(change, &block)
    end
    replacing(AttoWbs::ChangeApplier, :guarded, hook) { post_apply }
  end

  def post_apply(extra = {})
    changes = (1..3).map { |n| { op: 'create', key: "n#{n}", attrs: { project_id: 1, tracker_id: 1, subject: "Abriss #{n}" } } }
    post :apply, params: { project_id: 1, save: SAVE, changes: changes }.merge(extra)
  end

  def assert_given_up
    assert_response 409
    assert_equal 'no-store', response.headers['Cache-Control']
    assert_equal({ 'error' => I18n.t('atto_wbs.errors.save_given_up'), 'reason' => 'given_up' }, JSON.parse(response.body))
  end

  def tickets
    Issue.where('subject LIKE ?', 'Abriss %').count
  end

  def settle
    AttoWbs::SaveLog.new(@project, @jsmith, SAVE).settle[:state]
  end

  # Was ein Nachsehen auf einer anderen Verbindung jetzt erfährt, und wie viele Tickets es findet.
  def from_elsewhere
    seen = nil
    on_another_connection { seen = [settle, tickets] }
    seen
  end

  # Beendet die Sitzung der eigenen Verbindung, wie es ein Neustart der Datenbank oder ein gerissenes Netz täte.
  def kill_own_session
    connection = ActiveRecord::Base.lease_connection
    mysql = connection.adapter_name.match?(/mysql|trilogy/i)
    session = Integer(connection.select_value(mysql ? 'SELECT CONNECTION_ID()' : 'SELECT pg_backend_pid()'))
    on_another_connection { |other| other.execute(mysql ? "KILL #{session}" : "SELECT pg_terminate_backend(#{session})") }
    sleep 0.1 # die Datenbank braucht einen Augenblick dafür (siehe apply_lock_test.rb, assert_lock_gone)
  end
end
