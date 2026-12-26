# frozen_string_literal: true

require File.expand_path('../test_helper', __dir__)

# Das Aufräumen nach dem Speichern der Anordnung und der Rahmen wartet nicht auf fremde Sperren – und
# was zwei zugleich an derselben Zeile tun, geht gut aus.
#
# Eine zweite, echte Verbindung zur Datenbank hält hier in einer offenen Transaktion eine Sperre,
# während die erste speichert. Darum laufen diese Tests nicht in einer Transaktion: Was sie anlegen,
# muss für beide Verbindungen festgeschrieben sein. Die Tabellen des Plugins räumt teardown wieder
# leer; Redmines eigene Tabellen lädt Rails nach einem solchen Test von selbst neu.
class AttoWbsSweepLocksTest < ActiveSupport::TestCase
  include AttoWbsSecondConnection

  self.use_transactional_tests = false

  # Was eine andere Verbindung tut, die gerade ein Ticket und ein Projekt speichert.
  SAVING = ["UPDATE issues SET subject = 'in Arbeit' WHERE id = 2",
            "UPDATE projects SET description = 'in Arbeit' WHERE id = 3"].freeze

  def setup
    # Auch vorher: Ein abgebrochener Lauf hinterlässt festgeschriebene Zeilen.
    [AttoWbsNode, AttoWbsFrameNode, AttoWbsFrame].each(&:delete_all)
    Project.find(1).enable_module!(:issue_tracking)
    admin = User.find(1)
    scope = AttoWbs::MapScope.new(Project.find(1), admin)
    @layout = AttoWbs::LayoutStore.new(scope, admin)
    @frames = AttoWbs::FrameStore.new(scope, admin)
  end

  def teardown
    [AttoWbsNode, AttoWbsFrameNode, AttoWbsFrame].each(&:delete_all)
  end

  # Jemand hält eine Zeile fest, die das Aufräumen löschen will – etwa ein Speichern, das hängt. Das
  # eigene Speichern kommt trotzdem gleich zurück: Die gesperrte Zeile bleibt liegen, die freie
  # daneben geht, und den Rest räumt das nächste Speichern.
  def test_saving_the_layout_does_not_wait_for_a_locked_row_it_would_sweep
    held = node_of_a_deleted_issue(999_001)
    node_of_a_deleted_issue(999_002)
    result = while_another_connection_holds(row(held)) { @layout.write('i2' => entry) }
    assert_equal({ saved: 1, rejected: {} }, result)
    assert_equal [2, 999_001], AttoWbsNode.pluck(:ref_id).sort

    @layout.write({})
    assert_equal [2], AttoWbsNode.pluck(:ref_id)
  end

  # Jemand speichert gerade ein Ticket und ein Projekt (offene Transaktion). Auf MySQL/MariaDB las die
  # Löschanweisung des Aufräumens die Tickets sperrend und wartete darauf – auch wenn es gar nichts
  # aufzuräumen gab. Gesucht wird jetzt ohne Sperre.
  def test_saving_the_layout_does_not_wait_for_someone_who_is_saving_a_ticket
    node_of_a_deleted_issue(999_001)
    result = while_another_connection_holds(*SAVING) { @layout.write('i2' => entry, 'p3' => entry('rank' => 1)) }
    assert_equal({ saved: 2, rejected: {} }, result)
    assert_equal [2, 3], AttoWbsNode.pluck(:ref_id).sort
    assert_not_equal 'in Arbeit', Issue.find(2).subject
  end

  # Dasselbe für die Rahmen: ein gesperrtes Mitglied eines gelöschten Tickets und ein gesperrtes
  # Mitglied ohne Rahmen bleiben liegen, die freien daneben gehen.
  def test_saving_frames_does_not_wait_for_locked_members_it_would_sweep
    old = empty_frame('Alt')
    member(old.id, 1)
    held = [member(old.id, 999_001), member(999_999, 2)]
    member(old.id, 999_002)
    member(999_998, 2)
    result = while_another_connection_holds(*held.map { |record| row(record) }) { @frames.write('x1' => frame) }
    assert_equal [1, {}], [result[:saved], result[:rejected]]
    made = result[:created].fetch('x1')[1..].to_i
    assert_equal [[made, 1], [made, 2], [old.id, 1], [old.id, 999_001], [999_999, 2]].sort, members

    @frames.write({})
    assert_equal [[made, 1], [made, 2], [old.id, 1]].sort, members
  end

  def test_saving_frames_does_not_wait_for_someone_who_is_saving_a_ticket
    old = empty_frame('Alt')
    [1, 2, 999_001].each { |id| member(old.id, id) }
    AttoWbsFrameNode.create!(frame_id: old.id, kind: 'project', ref_id: 3)
    changed = frame('label' => 'Neu', 'nodes' => %w[i1 i2 p3])
    result = while_another_connection_holds(*SAVING) { @frames.write("f#{old.id}" => changed) }
    assert_equal [1, {}], [result[:saved], result[:rejected]]
    assert_equal [[old.id, 1], [old.id, 2], [old.id, 3]], members
    assert_equal 'Neu', old.reload.label
  end

  # Ein Rahmen ohne Mitglied, den gerade jemand festhält, bleibt liegen; der freie daneben geht. So ruft
  # der Controller das Aufräumen, wenn eine Anfrage keine Rahmen mitbringt.
  def test_sweeping_does_not_wait_for_a_locked_frame_without_members
    held, free = %w[Fest Frei].map { |label| empty_frame(label) }
    assert_nil(while_another_connection_holds(row(held)) { @frames.sweep })
    assert_equal [held.id], AttoWbsFrame.pluck(:id)
    assert_not AttoWbsFrame.exists?(free.id)

    @frames.sweep
    assert_equal 0, AttoWbsFrame.count
  end

  # Jemand anderes ändert dieselbe Zeile und schreibt fest, während das eigene Speichern sie schon gelesen
  # hat. MariaDB (REPEATABLE READ mit innodb_snapshot_isolation, Vorgabe ab 11.6) nimmt die eigene
  # Anweisung dann zurück: Fehler 1020 „Record has changed since last read“. Von vorn gelesen, gelingt
  # sie (siehe Retry). PostgreSQL und READ COMMITTED warten nur, bis der andere fertig ist.
  def test_saving_the_layout_survives_someone_else_changing_the_same_row
    row = AttoWbsNode.create!(kind: 'issue', ref_id: 1, parent_key: 'p1', rank: 3, updated_on: Time.current)
    result = with_strict_snapshots do
      while_another_connection_changes(-> { AttoWbsNode.where(id: row.id).update_all(rank: 5) }) do
        @layout.write('i1' => entry('rank' => 2))
      end
    end
    assert_equal({ saved: 1, rejected: {} }, result)
    assert_equal 2, row.reload.rank
  end

  def test_saving_frames_survives_someone_else_changing_the_same_frame
    old = empty_frame('Alt')
    member(old.id, 1)
    result = with_strict_snapshots do
      while_another_connection_changes(-> { AttoWbsFrame.where(id: old.id).update_all(label: 'Fremd') }) do
        @frames.write("f#{old.id}" => frame('label' => 'Meins'))
      end
    end
    assert_equal [1, {}], [result[:saved], result[:rejected]]
    assert_equal 'Meins', old.reload.label
    assert_equal [[old.id, 1], [old.id, 2]], members
  end

  # Jemand löscht den Rahmen, während ein anderer ihn ändert. Wer ändert, sperrt zuerst die Zeile des
  # Rahmens: Er wartet auf den Löschenden und erfährt dann, dass es den Rahmen nicht mehr gibt – statt
  # „gespeichert“ für einen Rahmen, den es nicht mehr gibt, und Mitglieder ohne Rahmen.
  def test_changing_a_frame_someone_else_is_deleting_reports_it_as_gone
    old = empty_frame('Alt')
    member(old.id, 1)
    deleting = lambda do
      AttoWbsFrameNode.where(frame_id: old.id).delete_all
      AttoWbsFrame.where(id: old.id).delete_all
    end
    result = with_strict_snapshots do
      while_another_connection_changes(deleting) { @frames.write("f#{old.id}" => frame('label' => 'Meins', 'nodes' => %w[i1 i2])) }
    end
    assert_equal [0, { "f#{old.id}" => 'unknown' }], [result[:saved], result[:rejected]]
    assert_equal 0, AttoWbsFrame.count
    assert_empty members
  end

  # Ein Rahmen verliert sein letztes altes Mitglied (das Ticket ist gelöscht, das Speichern eines Dritten
  # räumt auf) in dem Augenblick, in dem ihm jemand ein neues gibt. Wer den Rahmen ändert, hält seine
  # Zeile und die seiner Mitglieder fest: Das Aufräumen des Dritten wartet nicht darauf und lässt beides
  # liegen. Danach hat der Rahmen sein neues Mitglied; das verwaiste räumt das eigene Speichern weg.
  def test_a_frame_that_loses_its_last_member_while_someone_adds_one_stays
    # Das eigene Speichern hat gerade nachgesehen, welche Tickets in der Karte liegen; Ticket 3 gab es da noch.
    old, result, left = add_while_the_last_member_is_deleted(after: /FROM .issues./)
    assert_equal [[[old.id, 3]], true], left
    assert_equal [1, {}], [result[:saved], result[:rejected]]
    assert_equal [[old.id, 2]], members
    assert_equal 'Neu', old.reload.label

    @frames.sweep
    assert_equal [[old.id, 2]], members
    assert AttoWbsFrame.exists?(old.id)
  end

  # Dasselbe einen Augenblick früher: Der Rahmen ist gesperrt, nachgesehen wird erst danach – und da gibt es
  # Ticket 3 nicht mehr. Dann gibt es, wie sonst auch, den Rahmen für die Person nicht mehr (kein Mitglied, das sie
  # sieht): Die Antwort sagt das, und das Aufräumen nimmt ihn weg.
  def test_a_frame_whose_last_member_was_deleted_before_the_look_is_reported_as_gone
    old, result, left = add_while_the_last_member_is_deleted(after: /FROM .atto_wbs_frame_nodes. .*FOR UPDATE\z/)
    assert_equal [[[old.id, 3]], true], left
    assert_equal [0, { "f#{old.id}" => 'unknown' }], [result[:saved], result[:rejected]]
    assert_equal [[], false], [members, AttoWbsFrame.exists?(old.id)]
  end

  private

  # Der Rahmen hat nur Ticket 3; das eigene Speichern nimmt Ticket 2 dazu. Gleich nach seiner ersten Abfrage, auf
  # die after passt, löscht eine andere Sitzung Ticket 3 und räumt auf.
  # Liefert [Rahmen, Ergebnis, was die andere Sitzung danach vorfand: [Mitglieder, ob es den Rahmen gibt]].
  def add_while_the_last_member_is_deleted(after:)
    old = empty_frame('Alt')
    member(old.id, 3)
    saving = Thread.current
    pending = true
    left = nil
    listener = lambda do |_name, _start, _finish, _id, payload|
      next unless pending && Thread.current == saving && payload[:sql].match?(after)

      pending = false
      on_another_connection do
        Issue.where(id: 3).delete_all
        @frames.sweep
        left = [members, AttoWbsFrame.exists?(old.id)]
      end
    end
    result = ActiveSupport::Notifications.subscribed(listener, 'sql.active_record') do
      @frames.write("f#{old.id}" => frame('label' => 'Neu', 'nodes' => %w[i3 i2]))
    end
    assert_not pending
    [old, result, left]
  end

  def entry(overrides = {})
    { 'parent' => 'p1', 'pos' => [120, -40], 'side' => nil, 'rank' => nil }.merge(overrides)
  end

  def frame(overrides = {})
    { 'label' => 'Phase 1', 'color' => 'blue', 'kind' => 'nodes', 'nodes' => %w[i1 i2] }.merge(overrides)
  end

  def node_of_a_deleted_issue(id)
    AttoWbsNode.create!(kind: 'issue', ref_id: id, parent_key: 'p1', rank: 1, updated_on: Time.current)
  end

  def empty_frame(label)
    AttoWbsFrame.create!(label: label, color: 'red', kind: 'nodes', updated_on: Time.current)
  end

  def member(frame_id, issue_id)
    AttoWbsFrameNode.create!(frame_id: frame_id, kind: 'issue', ref_id: issue_id)
  end

  def members
    AttoWbsFrameNode.pluck(:frame_id, :ref_id).sort
  end
end
