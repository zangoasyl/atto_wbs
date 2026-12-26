# frozen_string_literal: true

require File.expand_path('../test_helper', __dir__)

# Fixtures wie in tree_builder_test.rb: Projekt 1 mit Unterprojekten 3, 4,
# 5 (privat) und darunter 6. Ticket 1, 2, 3, 7 liegen in Projekt 1, Ticket 5
# in Projekt 3, Ticket 6 im privaten Projekt 5, Ticket 4 in Projekt 2
# (außerhalb der Karte). dlopper (3) ist nur in 1 Mitglied.
class AttoWbsLayoutStoreTest < ActiveSupport::TestCase
  include AttoWbsTestHelper

  def setup
    [1, 3, 4, 5, 6].each { |id| Project.find(id).enable_module!(:issue_tracking) }
    @project = Project.find(1)
    @admin = User.find(1)
    @jsmith = User.find(2)
    @dlopper = User.find(3)
  end

  def store(user = @admin, project = @project)
    AttoWbs::LayoutStore.new(AttoWbs::MapScope.new(project, user), user)
  end

  def read(user = @admin, project = @project)
    scope = AttoWbs::MapScope.new(project, user)
    AttoWbs::LayoutStore.new(scope, user).read(scope.issues.pluck(:id))
  end

  def entry(overrides = {})
    { 'parent' => 'p1', 'pos' => [120, -40], 'side' => nil, 'rank' => nil }.merge(overrides)
  end

  def test_writes_and_reads_an_issue_entry
    result = store.write('i1' => entry('pos' => [120, -40.5], 'side' => 'L', 'rank' => 3))
    assert_equal({ saved: 1, rejected: {} }, result)
    assert_equal({ 'i1' => { parent: 'p1', pos: [120, -40.5], side: 'L', rank: 3 } }, read)
  end

  def test_whole_numbers_come_back_as_integers
    store.write('i1' => entry('pos' => [120.0, -40]))
    pos = read['i1'][:pos]
    assert_equal [120, -40], pos
    assert(pos.all? { |n| n.is_a?(Integer) })
  end

  # MariaDB führt float mit einfacher Genauigkeit: 12.3 käme als
  # 12.300000190734863 zurück.
  def test_fractions_come_back_as_written
    store.write('i1' => entry('pos' => [12.3, -4_999.26]))
    assert_equal [12.3, -4_999.26], read['i1'][:pos]
  end

  def test_writes_and_reads_a_subproject_entry
    store.write('p3' => entry('pos' => nil, 'side' => 'R', 'rank' => 0))
    assert_equal({ parent: 'p1', pos: nil, side: 'R', rank: 0 }, read['p3'])
  end

  def test_entry_without_position_keeps_rank_only
    store.write('i1' => entry('pos' => nil, 'rank' => 2))
    assert_equal({ parent: 'p1', pos: nil, side: nil, rank: 2 }, read['i1'])
  end

  def test_records_who_saved_and_when
    store(@jsmith).write('i1' => entry)
    row = AttoWbsNode.find_by(kind: 'issue', ref_id: 1)
    assert_equal 2, row.updated_by_id
    assert_in_delta Time.current, row.updated_on, 5
  end

  def test_nil_deletes_the_row
    store.write('i1' => entry)
    result = store.write('i1' => nil)
    assert_equal({ saved: 1, rejected: {} }, result)
    assert_equal 0, AttoWbsNode.count
  end

  def test_entry_without_values_deletes_the_row
    store.write('i1' => entry)
    store.write('i1' => { 'parent' => 'p1', 'pos' => nil, 'side' => nil, 'rank' => nil })
    assert_equal 0, AttoWbsNode.count
  end

  def test_deleting_a_missing_row_is_fine
    assert_equal({ saved: 1, rejected: {} }, store.write('i1' => nil))
  end

  def test_second_write_of_the_same_node_wins
    store(@admin).write('i1' => entry('pos' => [10, 10]))
    store(@jsmith).write('i1' => entry('pos' => [99, 99], 'parent' => 'i2'))
    assert_equal 1, AttoWbsNode.count
    row = AttoWbsNode.first
    assert_equal ['i2', 99.0, 99.0, 2], [row.parent_key, row.along, row.dy, row.updated_by_id]
  end

  def test_writes_of_different_nodes_are_merged
    store(@admin).write('i1' => entry('pos' => [10, 10]))
    store(@jsmith).write('i2' => entry('pos' => [20, 20]))
    assert_equal [10, 10], read['i1'][:pos]
    assert_equal [20, 20], read['i2'][:pos]
  end

  def test_rejects_nodes_outside_the_map
    result = store.write('i4' => entry, 'p2' => entry, 'p1' => entry, 'i999999' => entry)
    assert_equal 0, result[:saved]
    assert_equal %w[i4 i999999 p1 p2], result[:rejected].keys.sort
    assert_equal ['unknown'], result[:rejected].values.uniq
    assert_equal 0, AttoWbsNode.count
  end

  def test_rejects_nodes_the_user_cannot_see
    result = store(@dlopper).write('i6' => entry('parent' => 'p5'), 'p5' => entry, 'i1' => entry)
    assert_equal 1, result[:saved]
    assert_equal({ 'i6' => 'unknown', 'p5' => 'unknown' }, result[:rejected])
    assert_equal [['issue', 1]], AttoWbsNode.pluck(:kind, :ref_id)
  end

  def test_rejects_malformed_keys
    bad = ['', 'i', 'x1', 'i01', 'i1 ', 'i-1', 'i1;drop', 'n1', 'i12345678901']
    result = store.write(bad.to_h { |key| [key, entry] })
    assert_equal bad.sort, result[:rejected].keys.sort
    assert_equal 0, AttoWbsNode.count
  end

  def test_rejects_invalid_values_but_saves_the_rest
    bad = {
      'i1' => entry('pos' => ['x', 1]),
      'i2' => entry('pos' => [1e9, 0]),
      'i3' => entry('pos' => [1, 2, 3]),
      'i7' => entry('pos' => 'weit weg'),
      'p3' => entry('pos' => nil, 'rank' => -1),
      'p4' => entry('pos' => nil, 'rank' => 1.5),
      'p6' => entry('side' => 'X')
    }
    result = store.write(bad.merge('i8' => entry))
    assert_equal bad.keys.sort, result[:rejected].keys.sort
    assert_equal ['invalid'], result[:rejected].values.uniq
    assert_equal 1, result[:saved]
    assert_equal [8], AttoWbsNode.pluck(:ref_id)
  end

  def test_rejects_more_invalid_values
    bad = [
      entry('rank' => 1_000_001), entry('rank' => '3'), entry('pos' => [nil, 1]),
      entry('pos' => [Float::NAN, 0]), entry('pos' => [5_001, 0]), entry('pos' => [0, -5_000.5]), entry('side' => 'l'),
      entry('parent' => nil), entry('parent' => 'x9'), entry('parent' => 12), 'frei', 7, []
    ]
    bad.each do |value|
      result = store.write('i1' => value)
      assert_equal({ 'i1' => 'invalid' }, result[:rejected], value.inspect)
    end
    assert_equal 0, AttoWbsNode.count
  end

  def test_accepts_the_limits
    result = store.write('i1' => entry('pos' => [5_000, -5_000], 'rank' => 1_000_000))
    assert_equal({ saved: 1, rejected: {} }, result)
  end

  def test_read_leaves_out_nodes_the_user_cannot_see
    store.write('i6' => entry('parent' => 'p5'), 'p5' => entry, 'i1' => entry)
    assert_equal %w[i1 i6 p5], read(@admin).keys.sort
    assert_equal %w[i1], read(@dlopper).keys.sort
  end

  def test_read_leaves_out_entries_below_a_parent_outside_the_map
    store.write('i1' => entry('parent' => 'i6'), 'i2' => entry('parent' => 'i4'), 'i3' => entry('parent' => 'p1'))
    assert_equal %w[i1 i3], read(@admin).keys.sort # Ticket 4 liegt in Projekt 2
    assert_equal %w[i3], read(@dlopper).keys.sort # Ticket 6 sieht dlopper nicht
  end

  def test_read_leaves_out_other_maps_and_the_root
    AttoWbsNode.create!(kind: 'project', ref_id: 1, parent_key: 'p9', rank: 1, updated_on: Time.current)
    AttoWbsNode.create!(kind: 'issue', ref_id: 4, parent_key: 'p2', rank: 1, updated_on: Time.current)
    assert_empty read
  end

  def test_same_entry_shows_in_the_map_of_the_subproject
    store.write('i5' => entry('parent' => 'p3', 'pos' => [70, 30]))
    assert_equal [70, 30], read(@admin, Project.find(3))['i5'][:pos]
  end

  def test_rows_of_deleted_issues_are_swept_on_write
    store.write('i1' => entry, 'i2' => entry)
    Issue.find(1).destroy
    store.write('i3' => entry)
    assert_equal [2, 3], AttoWbsNode.where(kind: 'issue').pluck(:ref_id).sort
  end

  # Aufräumen ist Kür und läuft, nachdem alles festgeschrieben ist. Scheitert es an der Datenbank –
  # auf MySQL/MariaDB etwa als Opfer eines Deadlocks mit dem Speichern eines anderen –, bleibt das
  # Gespeicherte gespeichert und die Antwort dieselbe; der Fehler steht im Protokoll.
  def test_a_database_error_while_sweeping_does_not_fail_the_save
    logged = []
    Rails.logger.stubs(:warn).with { |text| logged << text }
    AttoWbs::Orphans.expects(:delete).at_least_once.raises(ActiveRecord::Deadlocked, 'Deadlock found when trying to get lock')
    assert_equal({ saved: 1, rejected: {} }, store.write('i1' => entry))
    assert_equal %w[i1], read.keys
    assert_equal 1, logged.count { |text| text.include?('attoWBS') && text.include?('Deadlock found') }
  end

  # Gelöscht wird nur, was gerade niemand sperrt (SKIP LOCKED, siehe sweep_locks_test.rb). Eine
  # Datenbank, die das nicht kennt, lehnt die Anweisung ab: Auch das ist nur ein Fehler beim Aufräumen.
  def test_a_database_that_refuses_to_skip_locked_rows_does_not_fail_the_save
    AttoWbsNode.create!(kind: 'issue', ref_id: 999_001, parent_key: 'p1', rank: 1, updated_on: Time.current)
    logged = []
    Rails.logger.stubs(:warn).with { |text| logged << text }
    # Das Speichern selbst sperrt gewöhnlich (FOR UPDATE ohne Zusatz): Das kennt jede.
    refuse = ->(lock, *clause) { clause.empty? ? lock.call : raise(ActiveRecord::StatementInvalid, 'syntax error at or near "SKIP"') }
    result = replacing(ActiveRecord::Relation, :lock, refuse) { store.write('i1' => entry) }
    assert_equal({ saved: 1, rejected: {} }, result)
    assert_equal [1, 999_001], AttoWbsNode.pluck(:ref_id).sort
    assert_equal 1, logged.count { |text| text.include?('attoWBS') && text.include?('SKIP') }
  end

  # Kein Aufräumen fragt mit „NOT IN (SELECT …)“: siehe orphans_test.rb.
  def test_the_sweep_never_asks_with_not_in
    statements = []
    listener = ->(_name, _start, _finish, _id, payload) { statements << payload[:sql] }
    ActiveSupport::Notifications.subscribed(listener, 'sql.active_record') { store.write({}) }
    assert_equal 2, statements.grep(/NOT \(?EXISTS/i).size, statements.inspect
    assert_empty statements.grep(/NOT IN/i)
  end

  # Neue Zeilen entstehen immer in derselben Reihenfolge, gleich, wie die Anfrage die Knoten nennt: Legen zwei
  # dieselben Knoten zugleich an, wartet einer auf den anderen, statt dass sie sich über Kreuz verklemmen.
  def test_new_rows_are_made_in_a_fixed_order
    AttoWbsNode.create!(kind: 'issue', ref_id: 3, parent_key: 'p1', rank: 1, updated_on: Time.current)
    Project.find(3).enable_module!(:issue_tracking)
    store.write('p3' => entry('rank' => 1), 'i5' => entry, 'i3' => entry, 'i2' => entry, 'i1' => entry)
    assert_equal [['issue', 1], ['issue', 2], ['issue', 5], ['project', 3]],
                 AttoWbsNode.where.not(ref_id: 3, kind: 'issue').order(:id).pluck(:kind, :ref_id)
  end

  # Auf MySQL/MariaDB kann das Speichern selbst das Opfer eines Deadlocks sein – im Versuch etwa zwei
  # neue Zeilen in absteigender Ticket-Folge gegen das Aufräumen eines anderen. Die Datenbank hat dann
  # alles zurückgenommen: noch einmal von vorn.
  def test_a_deadlock_while_saving_is_tried_again
    calls = 0
    original = AttoWbsNode.method(:transaction)
    AttoWbsNode.define_singleton_method(:transaction) do |**options, &block|
      calls += 1
      raise ActiveRecord::Deadlocked, 'Deadlock found when trying to get lock' if calls == 1

      original.call(**options, &block)
    end
    assert_equal({ saved: 2, rejected: {} }, store.write('i2' => entry, 'i1' => entry))
    assert_equal %w[i1 i2], read.keys.sort
    assert_equal 2, calls
  ensure
    AttoWbsNode.singleton_class.send(:remove_method, :transaction)
  end

  # Auch ein zweiter Deadlock in Folge ist noch kein Fehler: Das Speichern gelingt beim dritten Anlauf.
  def test_a_save_that_deadlocks_twice_in_a_row_succeeds_on_the_third_attempt
    attempts = failing_attempts(2) do
      assert_equal({ saved: 2, rejected: {} }, store.write('i2' => entry, 'i1' => entry))
    end
    assert_equal 3, attempts
    assert_equal %w[i1 i2], read.keys.sort
  end

  # Die Zahl der Anläufe ist begrenzt. Nach dem letzten gilt der Fehler der Datenbank, und gespeichert
  # ist nichts.
  def test_a_save_that_deadlocks_every_time_gives_up_after_the_last_attempt
    attempts = failing_attempts(99) do
      assert_raises(ActiveRecord::Deadlocked) { store.write('i2' => entry, 'i1' => entry) }
    end
    assert_equal AttoWbs::Retry::ATTEMPTS, attempts
    assert_equal 0, AttoWbsNode.count
  end

  # Was kein Deadlock und keine doppelte Zeile ist, wird nicht wiederholt – hier die abgelaufene
  # Wartezeit auf eine Sperre.
  def test_an_error_that_is_no_deadlock_is_not_tried_again
    attempts = failing_attempts(99, ActiveRecord::LockWaitTimeout) do
      assert_raises(ActiveRecord::LockWaitTimeout) { store.write('i1' => entry) }
    end
    assert_equal 1, attempts
    assert_equal 0, AttoWbsNode.count
  end

  # Scheitert ein Anlauf mittendrin – hier an der zweiten Zeile –, bleibt von ihm nichts zurück. Das gilt
  # auch, wenn der Aufrufer schon eine Transaktion offen hat: Das Speichern öffnet darin seinen eigenen
  # Abschnitt (requires_new), statt in der äußeren aufzugehen und seine halbe Arbeit dort liegen zu lassen.
  # (Die Transaktion, in der jeder Test läuft, zeigt das nicht: In ihr geht ohnehin keine andere auf.)
  def test_a_save_that_fails_midway_leaves_nothing_behind_even_inside_a_transaction
    saves = 0
    AttoWbsNode.define_method(:save!) do |*args, **options|
      saves += 1
      raise ActiveRecord::LockWaitTimeout, 'Lock wait timeout exceeded' if saves == 2

      super(*args, **options)
    end
    AttoWbsNode.transaction do
      assert_raises(ActiveRecord::LockWaitTimeout) { store.write('i2' => entry, 'i1' => entry) }
      assert_equal 2, saves
      assert_equal 0, AttoWbsNode.count
    end
    assert_equal 0, AttoWbsNode.count
  ensure
    AttoWbsNode.send(:remove_method, :save!)
  end

  # Die Hilfe failing_attempts zählt die Anläufe des Speicherns. Das Aufräumen danach öffnet eigene
  # Transaktionen (Orphans) auf demselben Modell: Die sind nicht gemeint und scheitern auch nicht mit.
  def test_failing_attempts_counts_the_attempts_of_the_save_and_not_the_sweep
    AttoWbsNode.create!(kind: 'issue', ref_id: 999_001, parent_key: 'p1', rank: 1, updated_on: Time.current)
    attempts = failing_attempts(1) { assert_equal 1, store.write('i1' => entry)[:saved] }
    assert_equal 2, attempts
    assert_not AttoWbsNode.exists?(ref_id: 999_001)
  end

  def test_rows_of_other_maps_survive_a_write
    AttoWbsNode.create!(kind: 'issue', ref_id: 4, parent_key: 'p2', rank: 1, updated_on: Time.current)
    store.write('i1' => entry)
    assert AttoWbsNode.exists?(kind: 'issue', ref_id: 4)
  end

  def test_empty_write_changes_nothing
    assert_equal({ saved: 0, rejected: {} }, store.write({}))
  end

  def test_number_of_queries_does_not_grow_with_the_number_of_rows
    ids = Issue.where(project_id: 1).pluck(:id)
    store.write(ids.first(2).to_h { |id| ["i#{id}", entry] })
    few = count_queries { read }
    store.write(ids.to_h { |id| ["i#{id}", entry] })
    assert_equal few, count_queries { read }
  end

  # --- Je Feld zusammenführen (Befund der Prüfung von Etappe 3) ---
  # Der Browser schickt je Knoten nur die Felder, die die Person geändert
  # hat. Was fehlt, bleibt, wie es gespeichert ist – auch wenn es inzwischen
  # jemand anderes geändert hat.

  def test_fields_left_out_keep_their_stored_value
    store.write('i1' => entry('pos' => [60, 170]))
    result = store(@jsmith).write('i1' => { 'parent' => 'p1', 'rank' => 2 })
    assert_equal({ saved: 1, rejected: {} }, result)
    assert_equal({ parent: 'p1', pos: [60, 170], side: nil, rank: 2 }, read['i1'])
    assert_equal @jsmith.id, AttoWbsNode.first.updated_by_id
  end

  def test_field_given_as_nil_is_cleared_and_the_others_stay
    store.write('i1' => entry('pos' => [60, 170], 'rank' => 2, 'side' => 'L'))
    store.write('i1' => { 'parent' => 'p1', 'pos' => nil })
    assert_equal({ parent: 'p1', pos: nil, side: 'L', rank: 2 }, read['i1'])
  end

  def test_row_without_any_value_left_is_deleted
    store.write('i1' => entry('pos' => [60, 170]))
    store.write('i1' => { 'parent' => 'p1', 'pos' => nil })
    assert_equal 0, AttoWbsNode.count
  end

  def test_partial_entry_creates_a_row
    store.write('i1' => { 'parent' => 'p1', 'rank' => 0 })
    assert_equal({ parent: 'p1', pos: nil, side: nil, rank: 0 }, read['i1'])
  end

  def test_partial_entry_clearing_a_field_of_a_missing_row_creates_nothing
    assert_equal({ saved: 1, rejected: {} }, store.write('i1' => { 'parent' => 'p1', 'pos' => nil }))
    assert_equal 0, AttoWbsNode.count
  end

  def test_values_stored_for_another_parent_do_not_carry_over
    store.write('i1' => entry('parent' => 'i2', 'pos' => [60, 170], 'rank' => 4))
    store.write('i1' => { 'parent' => 'p1', 'side' => 'R' })
    assert_equal({ parent: 'p1', pos: nil, side: 'R', rank: nil }, read['i1'])
  end

  def test_entry_without_any_field_changes_nothing
    store.write('i1' => entry('pos' => [60, 170]))
    stamp = AttoWbsNode.first.updated_on
    result = store(@jsmith).write('i1' => { 'parent' => 'i2' }, 'i2' => { 'parent' => 'p1' }, 'i3' => {})
    assert_equal({ saved: 3, rejected: {} }, result)
    assert_equal 1, AttoWbsNode.count
    row = AttoWbsNode.first
    assert_equal ['p1', @admin.id, stamp], [row.parent_key, row.updated_by_id, row.updated_on]
  end

  def test_same_values_again_do_not_change_who_saved
    store.write('i1' => entry('pos' => [60, 170]))
    store(@jsmith).write('i1' => { 'parent' => 'p1', 'pos' => [60, 170] })
    assert_equal @admin.id, AttoWbsNode.first.updated_by_id
  end

  def test_two_people_changing_different_fields_of_a_node_both_stay
    store(@admin).write('i1' => { 'parent' => 'p1', 'pos' => [60, 170] })
    store(@jsmith).write('i1' => { 'parent' => 'p1', 'rank' => 1 }, 'i2' => { 'parent' => 'p1', 'rank' => 0 })
    store(@admin).write('i1' => { 'parent' => 'p1', 'side' => 'L' })
    assert_equal({ parent: 'p1', pos: [60, 170], side: 'L', rank: 1 }, read['i1'])
    assert_equal({ parent: 'p1', pos: nil, side: nil, rank: 0 }, read['i2'])
  end

  def test_partial_entries_are_checked_field_by_field
    store.write('i1' => entry('pos' => [60, 170]))
    bad = [
      { 'parent' => 'p1', 'rank' => -1 }, { 'parent' => 'p1', 'pos' => [1] }, { 'parent' => 'p1', 'side' => 'X' },
      { 'rank' => 1 }, { 'parent' => 'x1', 'rank' => 1 }, { 'parent' => 'p1', 'pos' => [5_000.5, 0] },
      { 'parent' => 'p1', 'rank' => 1, 'side' => 'quer' }
    ]
    bad.each do |value|
      assert_equal({ 'i1' => 'invalid' }, store.write('i1' => value)[:rejected], value.inspect)
    end
    assert_equal({ parent: 'p1', pos: [60, 170], side: nil, rank: nil }, read['i1'])
  end

  def test_whole_entry_still_replaces_everything
    store.write('i1' => entry('pos' => [60, 170], 'rank' => 4, 'side' => 'L'))
    store.write('i1' => entry('pos' => nil, 'rank' => 1, 'side' => nil))
    assert_equal({ parent: 'p1', pos: nil, side: nil, rank: 1 }, read['i1'])
  end

  # --- Astfarbe und Symbole: Sie gehören zum Knoten, nicht zum Elternknoten ---

  def test_color_and_icons_need_no_parent
    result = store.write('i1' => { 'color' => 'red', 'icons' => %w[flag star] })
    assert_equal({ saved: 1, rejected: {} }, result)
    assert_equal({ 'i1' => { parent: nil, pos: nil, side: nil, rank: nil, color: 'red', icons: %w[flag star] } }, read)
    assert_equal '', AttoWbsNode.find_by(kind: 'issue', ref_id: 1).parent_key
  end

  def test_color_and_icons_come_with_the_layout_of_the_node
    store.write('i1' => entry('rank' => 2, 'color' => 'teal', 'icons' => ['pin']))
    assert_equal({ parent: 'p1', pos: [120, -40], side: nil, rank: 2, color: 'teal', icons: ['pin'] }, read['i1'])
  end

  def test_entries_without_color_and_icons_look_as_before
    store.write('i1' => entry)
    assert_equal %i[parent pos side rank], read['i1'].keys
  end

  def test_color_and_icons_stay_when_the_parent_changes
    store.write('i2' => entry('color' => 'blue', 'icons' => ['check']))
    store.write('i2' => { 'parent' => 'i1', 'rank' => 4 })
    assert_equal({ parent: 'i1', pos: nil, side: nil, rank: 4, color: 'blue', icons: ['check'] }, read['i2'])
  end

  def test_color_alone_does_not_touch_the_layout
    store.write('i1' => entry('pos' => [60, 170], 'rank' => 1))
    store(@jsmith).write('i1' => { 'color' => 'orange' })
    assert_equal({ parent: 'p1', pos: [60, 170], side: nil, rank: 1, color: 'orange' }, read['i1'])
    assert_equal @jsmith.id, AttoWbsNode.first.updated_by_id
  end

  def test_nil_clears_the_layout_but_keeps_color_and_icons
    store.write('i1' => entry('color' => 'green', 'icons' => %w[idea risk]))
    assert_equal({ saved: 1, rejected: {} }, store.write('i1' => nil))
    assert_equal({ parent: nil, pos: nil, side: nil, rank: nil, color: 'green', icons: %w[idea risk] }, read['i1'])
  end

  def test_clearing_color_and_icons_deletes_a_row_without_layout
    store.write('i1' => { 'color' => 'red', 'icons' => ['flag'] })
    store.write('i1' => { 'color' => nil, 'icons' => [] })
    assert_equal 0, AttoWbsNode.count
  end

  def test_clearing_color_keeps_a_row_with_layout
    store.write('i1' => entry('color' => 'red'))
    store.write('i1' => { 'color' => nil })
    assert_equal({ parent: 'p1', pos: [120, -40], side: nil, rank: nil }, read['i1'])
  end

  def test_rejects_unknown_colors_and_icons_but_saves_the_rest
    result = store.write(
      'i1' => { 'color' => 'magenta' }, 'i2' => { 'icons' => %w[flag star check clock] },
      'i3' => { 'icons' => %w[flag flag] }, 'i7' => { 'icons' => ['skull'] },
      'p3' => { 'icons' => 'flag' }, 'p4' => { 'color' => 7 }, 'p6' => { 'color' => 'teal', 'icons' => %w[flag star check] }
    )
    assert_equal 1, result[:saved]
    assert_equal %w[i1 i2 i3 i7 p3 p4], result[:rejected].keys.sort
    assert_equal ['invalid'], result[:rejected].values.uniq
    assert_equal [['project', 6]], AttoWbsNode.pluck(:kind, :ref_id)
  end

  def test_every_color_and_icon_of_the_set_is_accepted
    assert_equal %w[red orange yellow green teal blue violet pink grey], AttoWbs::LayoutStore::COLORS
    assert_equal %w[flag star question attention check clock idea risk lock pin], AttoWbs::LayoutStore::ICONS
    assert_equal 3, AttoWbs::LayoutStore::MAX_ICONS
    issues = [1, 2, 3, 7]
    AttoWbs::LayoutStore::COLORS.first(4).each_with_index { |color, index| store.write("i#{issues[index]}" => { 'color' => color }) }
    assert_equal AttoWbs::LayoutStore::COLORS.first(4), issues.map { |id| read["i#{id}"][:color] }
    AttoWbs::LayoutStore::ICONS.each_slice(3).with_index do |icons, index|
      store.write("i#{issues[index]}" => { 'icons' => icons })
      assert_equal icons, read["i#{issues[index]}"][:icons]
    end
  end

  def test_root_of_the_map_carries_color_and_icons_but_no_position
    result = store.write('p1' => { 'color' => 'violet', 'icons' => ['idea'] })
    assert_equal({ saved: 1, rejected: {} }, result)
    assert_equal({ parent: nil, pos: nil, side: nil, rank: nil, color: 'violet', icons: ['idea'] }, read['p1'])
    assert_equal({ 'p1' => 'unknown' }, store.write('p1' => entry('color' => 'red'))[:rejected])
    # Eine unbrauchbare Farbe ist unbrauchbar – nicht „den Knoten gibt es nicht“.
    assert_equal({ 'p1' => 'invalid' }, store.write('p1' => { 'color' => 'magenta' })[:rejected])
    assert_equal 'violet', read['p1'][:color]
    # In der Karte des Oberprojekts ist dasselbe Projekt ein Unterprojekt und zeigt dieselbe Farbe.
    store(@admin, Project.find(3)).write('p3' => { 'color' => 'pink' })
    assert_equal 'pink', read['p3'][:color]
  end

  def test_entry_below_a_parent_outside_the_map_shows_only_color_and_icons
    store.write('i1' => entry('parent' => 'i6', 'color' => 'grey'), 'i2' => entry('parent' => 'i6'))
    assert_equal({ parent: nil, pos: nil, side: nil, rank: nil, color: 'grey' }, read(@dlopper)['i1'])
    assert_nil read(@dlopper)['i2']
    assert_equal 'i6', read(@admin)['i1'][:parent]
  end

  def test_color_of_nodes_outside_the_map_is_neither_written_nor_read
    result = store(@dlopper).write('i6' => { 'color' => 'red' }, 'p5' => { 'icons' => ['flag'] }, 'i4' => { 'color' => 'red' })
    assert_equal 0, result[:saved]
    assert_equal %w[i4 i6 p5], result[:rejected].keys.sort
    store.write('i6' => { 'color' => 'red' })
    assert_nil read(@dlopper)['i6']
  end

  private

  def count_queries(&)
    count = 0
    counter = lambda do |_name, _start, _finish, _id, payload|
      count += 1 unless %w[SCHEMA TRANSACTION].include?(payload[:name]) || payload[:cached]
    end
    ActiveSupport::Notifications.subscribed(counter, 'sql.active_record', &)
    count
  end
end
