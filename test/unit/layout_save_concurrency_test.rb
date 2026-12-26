# frozen_string_literal: true

require File.expand_path('../test_helper', __dir__)

# Zwei Sitzungen speichern zugleich an derselben Anordnung. Eine zweite, echte Verbindung ändert hier
# etwas, während AttoWbs::LayoutSave arbeitet; darum laufen diese Tests nicht in einer Transaktion (siehe
# AttoWbsSecondConnection).
#
# Jeder Fall läuft, wie die Testdatenbank eingestellt ist, und – auf MySQL/MariaDB – eigens unter
# REPEATABLE READ mit und ohne innodb_snapshot_isolation: Unter REPEATABLE READ sieht eine Transaktion ab
# ihrer ersten Abfrage ohne Sperre einen festen Stand, und genau daran hingen die Fehler, um die es geht.
class AttoWbsLayoutSaveConcurrencyTest < ActiveSupport::TestCase
  include AttoWbsTestHelper
  include AttoWbsSecondConnection

  self.use_transactional_tests = false

  MOST = AttoWbs::FrameStore::MAX_MEMBERS

  def setup
    cleanup
    Project.find(1).enable_module!(:issue_tracking)
    @admin = User.find(1)
    @scope = AttoWbs::MapScope.new(Project.find(1), @admin)
    now = Time.current
    Issue.insert_all((1..(MOST + 10)).map do |n|
      { project_id: 1, tracker_id: 1, status_id: 1, priority_id: 5, author_id: 1, subject: "Zugleich #{n}",
        created_on: now, updated_on: now }
    end)
    @ids = Issue.where('subject LIKE ?', 'Zugleich %').order(:id).pluck(:id)
    # Zwei Rahmen: ein kleiner (Ticket 1) und, nach ihm angelegt, einer, dem fünf Knoten zur Grenze fehlen.
    @small = AttoWbsFrame.create!(label: 'Klein', color: 'blue', kind: 'nodes', updated_by_id: 1, updated_on: now)
    AttoWbsFrameNode.create!(frame_id: @small.id, kind: 'issue', ref_id: 1)
    @big = AttoWbsFrame.create!(label: 'Fast voll', color: 'blue', kind: 'nodes', updated_by_id: 1, updated_on: now)
    AttoWbsFrameNode.insert_all(@ids.first(MOST - 5).map { |id| { frame_id: @big.id, kind: 'issue', ref_id: id } })
  end

  def teardown
    cleanup
  end

  # --- Kein Rahmen wächst über die Grenze, auch nicht aus zwei Sitzungen zugleich ---

  # Zwei Sitzungen nehmen zugleich je fünf Knoten in denselben Rahmen, dem fünf zur Grenze fehlen. Die
  # eigene Anfrage ändert davor einen anderen Rahmen. Wer zuerst fertig ist, füllt den Rahmen; die andere
  # bekommt „full“ – auch unter REPEATABLE READ, wo ihre Transaktion sonst noch den Stand vor dem
  # Speichern der ersten sähe (505 Mitglieder).
  def test_two_sessions_cannot_fill_a_frame_beyond_its_limit
    assert_equal full, fill_from_two_sessions
  end

  def test_two_sessions_cannot_fill_a_frame_beyond_its_limit_under_repeatable_read
    assert_equal full, with_repeatable_read(snapshots: true) { fill_from_two_sessions }
  end

  def test_two_sessions_cannot_fill_a_frame_beyond_its_limit_under_repeatable_read_without_snapshot_isolation
    assert_equal full, with_repeatable_read(snapshots: false) { fill_from_two_sessions }
  end

  # --- Die Knoten lesen einen frischen Stand, auch wenn davor Rahmen gespeichert wurden ---

  # Während die eigene Anfrage ihre Rahmen schreibt, hängt jemand Ticket 1 um und speichert das. Die eigene
  # Anfrage nennt für Ticket 1 nur den Rang unter dem alten Elternknoten. Sie muss die Zeile lesen, wie
  # sie jetzt ist: Der Knoten hängt woanders, also zählt von dort nichts mehr (wie ohne Rahmen in der
  # Anfrage). Mit einem älteren Stand mischte sie ihren Rang in die Zeile des anderen – oder brauchte, wo
  # die Datenbank das bemerkt, einen zweiten Anlauf.
  def test_nodes_are_merged_with_what_another_session_saved_while_the_frames_were_written
    assert_equal fresh, save_while_a_node_moves
  end

  def test_nodes_are_merged_with_the_fresh_state_under_repeatable_read
    assert_equal fresh, with_repeatable_read(snapshots: true) { save_while_a_node_moves }
  end

  def test_nodes_are_merged_with_the_fresh_state_under_repeatable_read_without_snapshot_isolation
    assert_equal fresh, with_repeatable_read(snapshots: false) { save_while_a_node_moves }
  end

  # Die eigene Anfrage hat die Zeile von Ticket 1 gelesen, um ihren Rang unter p1 hineinzusetzen; bevor sie
  # schreibt, hängt jemand Ticket 1 um. Er muss warten, bis sie fertig ist: Sonst setzte sie ihren Rang in seine
  # Zeile – ein Platz unter dem neuen Elternknoten, den niemand gewählt hat.
  def test_a_node_is_not_changed_between_reading_and_writing_it
    assert_equal moved_last, move_a_node_while_it_is_merged
  end

  def test_a_node_is_not_changed_between_reading_and_writing_it_under_repeatable_read
    assert_equal moved_last, with_repeatable_read(snapshots: true) { move_a_node_while_it_is_merged }
  end

  # --- Was in der Karte liegt, wird gefragt, wenn der Rahmen an der Reihe ist ---

  # Eine andere Sitzung hält den Rahmen fest und verschiebt dabei ein Ticket aus der Karte (in ein fremdes Projekt).
  # Die eigene Anfrage nimmt genau dieses Ticket in den Rahmen und ändert seinen Platz; sie wartet auf den Rahmen.
  # Ist sie an der Reihe, liegt das Ticket nicht mehr in der Karte: Es kommt nicht in den Rahmen, und sein Platz
  # wird abgelehnt. (Früher galt, was vor dem Warten nachgesehen war.)
  def test_a_ticket_that_left_the_map_while_waiting_does_not_enter_the_frame
    assert_equal stayed_out, save_while_a_ticket_leaves
  end

  def test_a_ticket_that_left_the_map_while_waiting_does_not_enter_the_frame_under_repeatable_read
    assert_equal stayed_out, with_repeatable_read(snapshots: true) { save_while_a_ticket_leaves }
  end

  def test_a_ticket_that_left_the_map_while_waiting_does_not_enter_the_frame_under_repeatable_read_without_snapshot_isolation
    assert_equal stayed_out, with_repeatable_read(snapshots: false) { save_while_a_ticket_leaves }
  end

  # Nachgesehen wird ohne Sperre: Solange die eigene Anfrage noch schreibt, kann jeder die Tickets ändern, um die
  # es in ihr geht.
  def test_the_tickets_of_a_frame_stay_free_for_others
    changed = nil
    others_save = lambda do |store, accepted|
      result = store.call(accepted)
      on_another_connection do |connection|
        connection.execute(mysql?(connection) ? 'SET SESSION innodb_lock_wait_timeout = 1' : "SET lock_timeout = '500ms'")
        changed = Issue.where(id: [1, @ids.last]).update_all(subject: 'Zugleich geändert')
      ensure
        connection.execute(mysql?(connection) ? 'SET SESSION innodb_lock_wait_timeout = DEFAULT' : 'SET lock_timeout = DEFAULT')
      end
      result
    end
    answer = with_repeatable_read(snapshots: true) do
      replacing(AttoWbs::LayoutStore, :store, others_save) do
        save({ 'i1' => { 'parent' => 'p1', 'rank' => 3 } }, "f#{@small.id}" => frame('Klein neu', [1, @ids.last]))
      end
    end
    assert_equal [2, 'saved', 1, 1], [changed, answer[:status], answer[:saved], answer[:frames][:saved]]
  end

  # --- Was das sperrende Lesen der Mitglieder kostet ---

  # Unter REPEATABLE READ sperrt das Lesen der Mitglieder auch die Lücken um sie. Wer zugleich Knoten in
  # den Rahmen daneben nimmt, wartet deshalb kurz auf den anderen – gespeichert wird beides.
  def test_two_sessions_adding_to_neighbouring_frames_both_save
    assert_equal [1, 2, MOST - 4], add_to_neighbouring_frames
  end

  def test_two_sessions_adding_to_neighbouring_frames_both_save_under_repeatable_read
    assert_equal [1, 2, MOST - 4], with_repeatable_read(snapshots: true) { add_to_neighbouring_frames }
  end

  private

  def cleanup
    [AttoWbsNode, AttoWbsFrameNode, AttoWbsFrame].each(&:delete_all)
    Issue.where('subject LIKE ?', 'Zugleich %').delete_all
  end

  def save(nodes, frames)
    AttoWbs::LayoutSave.new(@scope, @admin).call(nodes, frames)
  end

  def frame(label, issue_ids)
    { 'label' => label, 'color' => 'blue', 'kind' => 'nodes', 'nodes' => issue_ids.map { |id| "i#{id}" } }
  end

  def members(frame)
    AttoWbsFrameNode.where(frame_id: frame.id).count
  end

  # Die andere Sitzung nimmt fünf Knoten in den großen Rahmen und schreibt kurz danach fest; die eigene
  # ändert erst den kleinen Rahmen und nimmt dann fünf andere in den großen.
  # Liefert [Antwort zu den Rahmen, Mitglieder des großen Rahmens].
  def fill_from_two_sessions
    AttoWbs::Retry.stubs(:wait)
    mine = @ids[MOST - 5, 5]
    theirs = @ids[MOST, 5]
    other = -> { AttoWbs::FrameStore.new(@scope, @admin).write("f#{@big.id}" => frame('Fast voll', theirs)) }
    answer = while_another_connection_changes(other) do
      save({}, "f#{@small.id}" => frame('Klein neu', [1]), "f#{@big.id}" => frame('Fast voll', mine))
    end
    [answer[:frames], members(@big)]
  end

  def full
    [{ saved: 1, rejected: { "f#{@big.id}" => 'full' }, created: {} }, MOST]
  end

  # Die eigene Anfrage ändert einen Rahmen und den Rang von Ticket 1 unter p1. Zwischen ihren Rahmen und
  # ihren Knoten hängt eine andere Sitzung Ticket 1 unter Ticket 2 und schreibt das fest.
  # Liefert [Status, Anläufe der Knoten, Elternknoten, Position längs, Position quer, Rang].
  def save_while_a_node_moves
    AttoWbs::Retry.stubs(:wait)
    row = AttoWbsNode.create!(kind: 'issue', ref_id: 1, parent_key: 'p1', along: 1, dy: 2, updated_on: Time.current)
    attempts = 0
    moved_meanwhile = lambda do |store, accepted|
      attempts += 1
      on_another_connection { AttoWbsNode.where(id: row.id).update_all(parent_key: 'i2', along: 5, dy: 6) }
      store.call(accepted)
    end
    answer = replacing(AttoWbs::LayoutStore, :store, moved_meanwhile) do
      save({ 'i1' => { 'parent' => 'p1', 'rank' => 3 } }, "f#{@small.id}" => frame('Klein neu', [1]))
    end
    row.reload
    [answer[:status], attempts, row.parent_key, row.along&.to_i, row.dy&.to_i, row.rank]
  end

  def fresh
    ['saved', 1, 'p1', nil, nil, 3]
  end

  # Liefert [Status der eigenen Anfrage, Elternknoten, Position längs, Position quer, Rang].
  def move_a_node_while_it_is_merged
    AttoWbs::Retry.stubs(:wait)
    AttoWbsNode.create!(kind: 'issue', ref_id: 1, parent_key: 'p1', along: 1, dy: 2, updated_on: Time.current)
    mover = nil
    moved_meanwhile = lambda do |rows_for, pairs|
      rows = rows_for.call(pairs).to_a
      mover ||= Thread.new do
        ActiveRecord::Base.connection_pool.with_connection do
          AttoWbs::LayoutStore.new(@scope, @admin).write('i1' => { 'parent' => 'i2', 'pos' => [5, 6] })
        end
      end
      mover.join(0.5) # fertig wird er hier nur, wenn ihn nichts aufhält
      rows
    end
    answer = replacing(AttoWbs::LayoutStore, :rows_for, only_here(moved_meanwhile)) { save({ 'i1' => { 'parent' => 'p1', 'rank' => 3 } }, nil) }
    mover.join(WAIT)
    row = AttoWbsNode.find_by(kind: 'issue', ref_id: 1)
    [answer[:status], row.parent_key, row.along&.to_i, row.dy&.to_i, row.rank]
  end

  def moved_last
    ['saved', 'i2', 5, 6, nil]
  end

  # Die Ersatzmethode gilt nur auf dem Thread des Tests; alle anderen rufen die ursprüngliche.
  def only_here(replacement)
    here = Thread.current
    ->(original, *args) { Thread.current == here ? replacement.call(original, *args) : original.call(*args) }
  end

  # Liefert [Antwort zu den Rahmen, abgelehnte Knoten, Mitglieder des kleinen Rahmens, Zeilen der Anordnung].
  def save_while_a_ticket_leaves
    AttoWbs::Retry.stubs(:wait)
    leaving = @ids.last
    other = lambda do
      AttoWbsFrame.where(id: @small.id).update_all(label: 'Fremd')
      Issue.where(id: leaving).update_all(project_id: 2)
    end
    answer = while_another_connection_changes(other) do
      save({ "i#{leaving}" => { 'parent' => 'p1', 'rank' => 1 } }, "f#{@small.id}" => frame('Klein neu', [1, leaving]))
    end
    [answer[:frames], answer[:rejected], AttoWbsFrameNode.where(frame_id: @small.id).pluck(:ref_id), AttoWbsNode.count]
  end

  def stayed_out
    [{ saved: 1, rejected: {}, created: {} }, { "i#{@ids.last}" => 'unknown' }, [1], 0]
  end

  def mysql?(connection)
    connection.adapter_name.match?(/mysql|trilogy/i)
  end

  # Die andere Sitzung nimmt einen Knoten in den kleinen Rahmen – er steht danach am Ende seiner
  # Mitglieder – und schreibt kurz danach fest; die eigene nimmt Ticket 2 in den großen Rahmen daneben: an
  # dessen Anfang, in dieselbe Lücke des Index.
  # Liefert [gespeicherte Rahmen der eigenen Anfrage, Mitglieder des kleinen, Mitglieder des großen].
  def add_to_neighbouring_frames
    AttoWbs::Retry.stubs(:wait)
    other = -> { AttoWbs::FrameStore.new(@scope, @admin).write("f#{@small.id}" => frame('Klein', [1, @ids.last])) }
    answer = while_another_connection_changes(other) { save({}, "f#{@big.id}" => frame('Fast voll', [2])) }
    [answer[:frames][:saved], members(@small), members(@big)]
  end
end
