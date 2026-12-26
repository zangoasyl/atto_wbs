# frozen_string_literal: true

require File.expand_path('../test_helper', __dir__)

# AttoWbs::LayoutSave speichert die Anordnung einer Anfrage – Knoten und Rahmen – ganz oder gar nicht
# und sagt in seiner Antwort, was gilt. Fixtures wie in layout_store_test.rb. Mit einer zweiten
# Verbindung, die eine Sperre hält, prüft es test/functional/atto_wbs_concurrency_test.rb.
class AttoWbsLayoutSaveTest < ActiveSupport::TestCase
  include AttoWbsTestHelper

  NODES = { 'i1' => { 'parent' => 'p1', 'pos' => [50, 20], 'side' => nil, 'rank' => nil }, 'i2' => { 'color' => 'red' } }.freeze
  FRAME = { 'label' => 'Phase 1', 'color' => 'blue', 'kind' => 'nodes', 'nodes' => %w[i1 i2] }.freeze
  FAILED = { status: 'rejected', reason: 'failed', error: I18n.t('atto_wbs.errors.layout_failed', locale: :en) }.freeze

  def setup
    [1, 3, 4, 5, 6].each { |id| Project.find(id).enable_module!(:issue_tracking) }
    @admin = User.find(1)
    @scope = AttoWbs::MapScope.new(Project.find(1), @admin)
    @logged = []
    Rails.logger.stubs(:error).with { |text| @logged << text }
  end

  def save(nodes, frames)
    AttoWbs::LayoutSave.new(@scope, @admin).call(nodes, frames)
  end

  def stored
    [AttoWbsNode.count, AttoWbsFrame.count, AttoWbsFrameNode.count]
  end

  def test_saves_nodes_and_frames_and_answers_for_both
    answer = save(NODES.merge('i4' => NODES['i1']), 'x1' => FRAME, 'x2' => FRAME.merge('color' => 'magenta'))
    frame = AttoWbsFrame.first
    assert_equal({ status: 'saved', saved: 2, rejected: { 'i4' => 'unknown' },
                   frames: { saved: 1, rejected: { 'x2' => 'invalid' }, created: { 'x1' => "f#{frame.id}" } } }, answer)
    assert_equal [2, 1, 2], stored
    assert_equal [@admin.id, @admin.id], [AttoWbsNode.first.updated_by_id, frame.updated_by_id]
  end

  # Nennt die Anfrage keine Rahmen, sagt die Antwort nichts über Rahmen. Aufgeräumt wird trotzdem beides.
  def test_without_frames_the_answer_names_none_but_both_are_swept
    AttoWbsNode.create!(kind: 'issue', ref_id: 999_001, parent_key: 'p1', rank: 1, updated_on: Time.current)
    AttoWbsFrameNode.create!(frame_id: 999_999, kind: 'issue', ref_id: 1)
    assert_equal({ status: 'saved', saved: 2, rejected: {} }, save(NODES, nil))
    assert_equal [2, 0, 0], stored
  end

  # Scheitert das Speichern der Rahmen, ist auch von den Knoten nichts gespeichert – und umgekehrt.
  # Die Rahmen werden zuerst geschrieben: Der erste Test bestünde auch, wenn Rahmen und Knoten jedes für
  # sich festgeschrieben würden. Dass beides eine Transaktion ist, belegt erst der zweite (die Rahmen
  # sind geschrieben, dann scheitern die Knoten).
  def test_a_failure_while_saving_the_frames_leaves_nothing_of_the_nodes_behind
    AttoWbsFrameNode.stubs(:create!).raises(ActiveRecord::LockWaitTimeout, 'Lock wait timeout exceeded')
    assert_equal FAILED, I18n.with_locale(:en) { save(NODES, 'x1' => FRAME) }
    assert_equal [0, 0, 0], stored
    assert_equal 1, @logged.count { |text| text.include?('attoWBS') && text.include?('Lock wait timeout exceeded') }
  end

  def test_a_failure_while_saving_the_nodes_leaves_nothing_of_the_frames_behind
    AttoWbsNode.any_instance.stubs(:save!).raises(ActiveRecord::LockWaitTimeout, 'Lock wait timeout exceeded')
    assert_equal FAILED, I18n.with_locale(:en) { save(NODES, 'x1' => FRAME) }
    assert_equal [0, 0, 0], stored
  end

  # Auch was kein Fehler der Datenbank ist, endet nicht als Fehler der Anfrage, solange nichts gespeichert
  # ist: Die Antwort sagt „nicht gespeichert“, die Ursache steht mit ihrer Herkunft im Protokoll.
  def test_an_unexpected_error_is_answered_and_logged_too
    AttoWbsFrame.stubs(:create!).raises(NoMethodError, 'undefined method für den Test')
    assert_equal FAILED, I18n.with_locale(:en) { save(NODES, 'x1' => FRAME) }
    assert_equal [0, 0, 0], stored
    assert_equal 1, @logged.count { |text| text.include?('NoMethodError') && text.include?('layout_save.rb') }
  end

  # Nimmt die Datenbank einen Anlauf zurück, beginnen Rahmen und Knoten zusammen von vorn. Nach zwei
  # Deadlocks steht alles genau einmal da, und die Antwort nennt den Rahmen, den es gibt.
  def test_a_save_that_deadlocks_twice_saves_nodes_and_frames_once_on_the_third_attempt
    answer = nil
    attempts = failing_attempts(2) { answer = save(NODES, 'x1' => FRAME) }
    assert_equal 3, attempts
    assert_equal [2, 1, 2], stored
    assert_equal({ status: 'saved', saved: 2, rejected: {},
                   frames: { saved: 1, rejected: {}, created: { 'x1' => "f#{AttoWbsFrame.first.id}" } } }, answer)
    assert_empty @logged
  end

  # Ein Anlauf scheitert mittendrin: Sein Rahmen und dessen Mitglieder sind schon geschrieben, bei den
  # Knoten nimmt die Datenbank ihn als Opfer eines Deadlocks zurück. Der nächste beginnt von vorn und
  # gelingt. Danach gibt es genau einen Rahmen mit seinen Mitgliedern und die Knoten, und created zeigt
  # auf den Rahmen, den es gibt – nicht auf den des zurückgenommenen Anlaufs.
  def test_a_save_that_deadlocks_midway_after_its_frames_were_written_leaves_exactly_one_frame
    AttoWbs::Retry.stubs(:wait)
    saves = 0
    written = nil
    deadlock_once = lambda do |save, *args|
      saves += 1
      if saves == 1
        written = [AttoWbsFrame.count, AttoWbsFrameNode.count, AttoWbsFrame.maximum(:id)]
        raise ActiveRecord::Deadlocked, 'Deadlock found when trying to get lock'
      end
      save.call(*args)
    end
    answer = replacing(AttoWbsNode, :save!, deadlock_once) { save(NODES, 'x1' => FRAME) }

    assert_equal [1, 2], written.first(2) # als der erste Anlauf scheiterte, standen seine Rahmen schon da
    frames = AttoWbsFrame.pluck(:id)
    assert_equal 1, frames.size
    assert_not_equal written.last, frames.first
    assert_equal({ status: 'saved', saved: 2, rejected: {},
                   frames: { saved: 1, rejected: {}, created: { 'x1' => "f#{frames.first}" } } }, answer)
    assert_equal [2, 1, 2], stored
    assert_equal %w[i1 i2], AttoWbsFrameNode.where(frame_id: frames.first).order(:ref_id).map(&:key)
    assert_equal [[1, 'p1'], [2, '']], AttoWbsNode.order(:ref_id).pluck(:ref_id, :parent_key)
    assert_empty @logged
  end

  # Die Zahl der Anläufe ist begrenzt. Danach gilt: nichts gespeichert, und die Antwort sagt es.
  def test_a_save_that_deadlocks_every_time_gives_up_and_answers_that_nothing_is_saved
    answer = nil
    attempts = failing_attempts(99) { answer = I18n.with_locale(:en) { save(NODES, 'x1' => FRAME) } }
    assert_equal AttoWbs::Retry::ATTEMPTS, attempts
    assert_equal FAILED, answer
    assert_equal [0, 0, 0], stored
    assert_equal 1, @logged.count { |text| text.include?('ActiveRecord::Deadlocked') }
  end

  # Eine abgelaufene Wartezeit auf eine Sperre wird nicht wiederholt.
  def test_an_error_that_is_no_deadlock_is_not_tried_again
    answer = nil
    attempts = failing_attempts(99, ActiveRecord::LockWaitTimeout) { answer = I18n.with_locale(:en) { save(NODES, 'x1' => FRAME) } }
    assert_equal [1, FAILED, [0, 0, 0]], [attempts, answer, stored]
  end

  # Scheitert erst das Festschreiben selbst, weiß auch der Server nicht, ob gespeichert ist. Das bleibt
  # ein Fehler – „nicht gespeichert“ wäre geraten.
  def test_a_failure_of_the_commit_itself_stays_an_error
    original = AttoWbsNode.method(:transaction)
    AttoWbsNode.define_singleton_method(:transaction) do |**options, &block|
      original.call(**options, &block)
      raise ActiveRecord::ConnectionFailed, 'server closed the connection unexpectedly'
    end
    assert_raises(ActiveRecord::ConnectionFailed) { save(NODES, 'x1' => FRAME) }
    assert_empty @logged
  ensure
    AttoWbsNode.singleton_class.send(:remove_method, :transaction)
  end

  # Anders, wenn die Datenbank beim Festschreiben selbst meldet, dass sie die Transaktion zurückgenommen
  # hat (so meldet ein Galera-Verbund einen Konflikt): Dann steht fest, dass nichts gespeichert ist. Das
  # wird wiederholt wie jeder Deadlock, und bleibt es dabei, sagt es die Antwort.
  def test_a_commit_the_database_took_back_is_tried_again_and_then_answered_as_not_saved
    AttoWbs::Retry.stubs(:wait)
    original = AttoWbsNode.method(:transaction)
    commits = 0
    AttoWbsNode.define_singleton_method(:transaction) do |**options, &block|
      original.call(**options) do
        block.call
        commits += 1
        raise ActiveRecord::Rollback
      end
      raise ActiveRecord::Deadlocked, 'Deadlock found when trying to get lock'
    end
    answer = I18n.with_locale(:en) { save(NODES, 'x1' => FRAME) }
    assert_equal [AttoWbs::Retry::ATTEMPTS, FAILED, [0, 0, 0]], [commits, answer, stored]
    assert_equal 1, @logged.count { |text| text.include?('ActiveRecord::Deadlocked') }
  ensure
    AttoWbsNode.singleton_class.send(:remove_method, :transaction)
  end

  # Aufgeräumt wird, wenn alles festgeschrieben ist. Was dabei scheitert, ändert an der Antwort nichts –
  # auch nichts, was kein Fehler der Datenbank ist.
  def test_a_failure_while_sweeping_does_not_change_the_answer
    Rails.logger.stubs(:warn)
    AttoWbs::Orphans.stubs(:delete).raises(ActiveRecord::ConnectionFailed, 'server closed the connection unexpectedly')
    answer = save(NODES, 'x1' => FRAME)
    assert_equal ['saved', 2, 1], [answer[:status], answer[:saved], answer[:frames][:saved]]
    assert_equal [2, 1, 2], stored
  end

  # Eine Anfrage räumt höchstens Orphans::LIMIT verwaiste Zeilen weg – Knoten und Rahmen zusammen –, den
  # Rest die nächsten: Nach dem Löschen eines sehr großen Projekts wartet so niemand Sekunden auf seine
  # Antwort, und liegen bleibt trotzdem nichts.
  def test_a_request_sweeps_only_so_many_orphans_and_the_next_ones_take_the_rest
    limit = AttoWbs::Orphans::LIMIT
    now = Time.current
    (1..(limit + 7)).each_slice(1_000) do |part|
      AttoWbsNode.insert_all(part.map { |n| { kind: 'issue', ref_id: 2_000_000 + n, parent_key: 'p1', rank: 1, updated_on: now } })
    end
    AttoWbsFrameNode.insert_all((1..5).map { |n| { frame_id: 999_999, kind: 'issue', ref_id: n } })

    assert_equal 'saved', save(NODES, nil)[:status]
    assert_equal [2 + 7, 5], [AttoWbsNode.count, AttoWbsFrameNode.count]
    assert_equal 'saved', save(NODES, nil)[:status]
    assert_equal [2, 0], [AttoWbsNode.count, AttoWbsFrameNode.count]
  end

  # Nach einem Speichern, das die Datenbank zurückgenommen hat, wird nicht auch noch aufgeräumt.
  def test_nothing_is_swept_after_a_save_that_was_taken_back
    AttoWbsFrame.stubs(:create!).raises(ActiveRecord::LockWaitTimeout, 'Lock wait timeout exceeded')
    AttoWbs::Orphans.expects(:delete).never
    assert_equal 'rejected', save(NODES, 'x1' => FRAME)[:status]
  end

  # Die Rahmen stehen in der Transaktion vorn (siehe LayoutSave): Erst wird die Zeile des Rahmens
  # gesperrt, dann kommen die Knoten.
  def test_frames_are_written_before_nodes
    key = AttoWbs::FrameStore.new(@scope, @admin).write('x1' => FRAME)[:created].fetch('x1')
    statements = []
    listener = ->(_name, _start, _finish, _id, payload) { statements << payload[:sql] unless payload[:name] == 'SCHEMA' }
    ActiveSupport::Notifications.subscribed(listener, 'sql.active_record') { save(NODES, key => FRAME.merge('label' => 'Neu')) }
    lock = statements.index { |sql| sql =~ /atto_wbs_frames.* FOR UPDATE/ }
    node = statements.index { |sql| sql =~ /\AINSERT INTO .atto_wbs_nodes/ }
    assert lock && node, statements.inspect
    assert_operator lock, :<, node
  end
end
