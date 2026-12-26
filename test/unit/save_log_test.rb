# frozen_string_literal: true

require File.expand_path('../test_helper', __dir__)
require 'concurrent/atomic/cyclic_barrier'

# AttoWbs::SaveLog führt je Speichern eine Zeile unter der Kennung, die der Browser ihm gibt: Wer nach
# verlorener Antwort nachsieht (settle), erfährt, was daraus wurde – und ein Speichern, das der Server noch
# nicht begonnen hat, wird dabei für ungültig erklärt. Diese Tests laufen auf mehreren echten Verbindungen,
# darum nicht in einer Transaktion (siehe AttoWbsSecondConnection).
class AttoWbsSaveLogTest < ActiveSupport::TestCase
  include AttoWbsTestHelper
  include AttoWbsSecondConnection

  self.use_transactional_tests = false

  TOKEN = '0b6f3c0e-7d0f-4a52-9a53-2f8d6f0f5a11'
  ANSWER = { results: [{ key: 'n1', status: 'created', id: 17 }], layout: { status: 'saved', saved: 1, rejected: {} } }.freeze
  PLAIN = { 'results' => [{ 'key' => 'n1', 'status' => 'created', 'id' => 17 }],
            'layout' => { 'status' => 'saved', 'saved' => 1, 'rejected' => {} } }.freeze

  def setup
    AttoWbsSave.delete_all # auch vorher: Ein abgebrochener Lauf hinterlässt festgeschriebene Zeilen
    saves_noted_since(1.year.ago)
    @project = Project.find(1)
    @jsmith = User.find(2)
    @guest = User.anonymous
  end

  def teardown
    AttoWbsSave.delete_all
    pool = ActiveRecord::Base.connection_pool
    pool.release_connection
    pool.connections.each { |connection| connection.throw_away! unless connection.in_use? }
  end

  # --- Die Kennung ---

  def test_a_token_has_16_to_64_letters_digits_and_hyphens
    [TOKEN, 'a' * 16, 'Z9-' * 21, 'a' * 64].each { |token| assert AttoWbs::SaveLog.token?(token), token }
    [nil, 7, true, [], {}, '', 'a' * 15, 'a' * 65, "#{'a' * 20}\n", "#{'a' * 20} ", 'ä' * 20, "#{'a' * 20}_", "#{'a' * 20}\u0000"].each do |token|
      assert_not AttoWbs::SaveLog.token?(token), token.inspect
    end
  end

  # --- Der gewöhnliche Weg ---

  def test_settle_after_a_finished_save_repeats_its_answer
    assert_equal ANSWER, save { ANSWER }
    assert_equal({ state: 'done', answer: PLAIN }, settle)
    assert_equal({ state: 'done', answer: PLAIN }, settle, 'nachsehen lässt sich, sooft man will')
  end

  # Ohne Anordnung in der Anfrage steht in der gemerkten Antwort layout: null (Vertrag mit dem Browser).
  def test_the_remembered_answer_names_a_missing_layout_as_null
    save { { results: [] } }
    assert_equal({ state: 'done', answer: { 'results' => [], 'layout' => nil } }, settle)
  end

  # Die Antwort trägt Fehlertexte mit beliebigen Zeichen – auch solchen, die eine Datenbank mit utf8mb3 oder
  # PostgreSQL (NUL) in einem Text nicht annimmt. Sie kommt zurück, wie sie hinausging.
  def test_the_remembered_answer_keeps_every_character
    text = "„Ärger“ \u{1F4A5} \u0000 <b>&"
    save { { results: [{ key: 'i1', status: 'rejected', errors: [text] }] } }
    assert_equal text, settle[:answer]['results'].first['errors'].first
    assert_predicate AttoWbsSave.noted.pick(:answer), :ascii_only?
  end

  # Größer als 64 KB (die Spaltenart TEXT von MySQL/MariaDB) wird eine Antwort leicht: 1.000 Änderungen mit Meldungen.
  def test_a_large_answer_fits
    long = { results: Array.new(1_000) { |n| { key: "i#{n}", status: 'rejected', errors: ['x' * 300] } } }
    save { long }
    assert_equal ['done', 1_000, 'x' * 300], [settle[:state], settle[:answer]['results'].size, settle[:answer]['results'].last['errors'].first]
  end

  # --- Eine Kennung gilt einmal ---

  def test_a_token_that_was_settled_first_is_never_applied
    assert_equal({ state: 'void' }, settle)
    assert_equal ['superseded', false], attempt
    assert_equal({ state: 'void' }, settle, 'es bleibt dabei')
  end

  def test_a_token_that_was_used_is_not_applied_again
    save { ANSWER }
    assert_equal ['duplicate', false], attempt
    assert_equal({ state: 'done', answer: PLAIN }, settle, 'die erste Antwort bleibt')
  end

  def test_a_token_is_not_applied_again_while_its_save_is_running
    second = nil
    save do
      on_another_connection { second = attempt }
      ANSWER
    end
    assert_equal ['duplicate', false], second
    assert_equal 'done', settle[:state]
  end

  # Groß- und Kleinschreibung zählt, auch auf MySQL/MariaDB mit ihrer nachsichtigen Vorgabe.
  def test_tokens_that_differ_only_in_case_are_different
    save('AbCdEfGh-12345678') { ANSWER }
    assert_equal({ state: 'void' }, settle('abcdefgh-12345678'))
    assert_equal 'done', settle('AbCdEfGh-12345678')[:state]
  end

  def test_the_same_token_in_another_project_is_another_save
    save { ANSWER }
    assert_equal({ state: 'void' }, AttoWbs::SaveLog.new(Project.find(2), @jsmith, TOKEN).settle)
  end

  # --- Der Wettlauf zwischen settle und apply ---

  # Beide legen dieselbe Zeile an; der eindeutige Index lässt genau einen durch. Nie sagt settle „nichts davon
  # wird gespeichert“, und das Speichern läuft doch – und immer kommt einer von beiden zum Zug. Unter REPEATABLE
  # READ ebenso: Entschieden wird vom Index, nicht von etwas Gelesenem.
  def test_exactly_one_of_settle_and_apply_wins_the_race
    assert_a_fair_race race
  end

  def test_exactly_one_of_settle_and_apply_wins_the_race_under_repeatable_read
    assert_a_fair_race(race { |run| with_repeatable_read(snapshots: true) { run.call } })
  end

  def test_exactly_one_of_settle_and_apply_wins_the_race_under_repeatable_read_without_snapshot_isolation
    assert_a_fair_race(race { |run| with_repeatable_read(snapshots: false) { run.call } })
  end

  # Der Wettlauf Schritt für Schritt: settle hat seine Zeile angelegt, aber noch nicht festgeschrieben. Das
  # Speichern wartet auf sie und bekommt dann „superseded“, statt loszulaufen.
  def test_a_save_waits_for_a_settle_that_is_about_to_commit
    result = while_another_connection_changes(-> { insert_row('void') }) { attempt }
    assert_equal ['superseded', false], result
  end

  # Umgekehrt: Das Speichern hat seine Zeile angelegt, aber noch nicht festgeschrieben. settle wartet und sieht dann, dass es begonnen hat.
  def test_a_settle_waits_for_a_save_that_is_about_to_begin
    result = while_another_connection_changes(-> { insert_row('started') }) { settle }
    assert_equal({ state: 'unknown' }, result) # die Zeile nennt keine Sperre und ist alt: siehe insert_row
  end

  # Nimmt der andere sein Anlegen zurück, gilt es nicht: settle kommt selbst zum Zug.
  def test_a_settle_wins_when_the_other_takes_its_row_back
    result = nil
    holding = Queue.new
    other = Thread.new do
      ActiveRecord::Base.connection_pool.with_connection do
        AttoWbsSave.transaction do
          insert_row('started')
          holding << true
          sleep 0.3
          raise ActiveRecord::Rollback
        end
      end
    end
    holding.pop(timeout: WAIT)
    result = settle
    other.join(WAIT)
    assert_equal [{ state: 'void' }, ['void']], [result, AttoWbsSave.noted.pluck(:state)]
  end

  # --- „Läuft noch“, „gerade fertig geworden“, „abgebrochen“ ---

  def test_settle_is_busy_while_the_save_runs_and_done_as_soon_as_it_ends
    seen = nil
    save do
      on_another_connection { seen = settle }
      ANSWER
    end
    assert_equal({ state: 'busy' }, seen)
    assert_equal 'done', settle[:state]
  end

  # Die Antwort steht fest, bevor die Sperre frei ist: Wer die Zeile noch als begonnen liest und danach keine
  # Sperre mehr findet, liest noch einmal – und findet die Antwort, statt „abgebrochen“ zu melden.
  def test_a_save_that_ends_between_the_two_looks_is_done_not_aborted
    finish = Queue.new
    ready = Queue.new
    saving = Thread.new do
      save do
        ready << true
        finish.pop(timeout: HOLD)
        ANSWER
      end
    end
    ready.pop(timeout: WAIT)
    ends_now = lambda do |running, *args|
      finish << :go
      saving.join(WAIT)
      running.call(*args)
    end
    result = replacing(AttoWbs::ApplyLock.singleton_class, :running?, ends_now) { settle }
    assert_equal({ state: 'done', answer: PLAIN }, result)
  end

  # Rails merkt sich innerhalb einer Anfrage die Antworten auf gleiche Abfragen – der zweite Blick auf die Zeile fragt trotzdem.
  def test_the_second_look_is_not_answered_from_the_query_cache
    row = insert_row('started', place: here, alive_at: Time.now.to_i)
    done_meanwhile = lambda do |_running, *_args|
      on_another_connection { AttoWbsSave.where(id: row.id).update_all(state: 'done', answer: JSON.generate(PLAIN)) }
      false
    end
    result = replacing(AttoWbs::ApplyLock.singleton_class, :running?, done_meanwhile) { ActiveRecord::Base.cache { settle } }
    assert_equal 'done', result[:state]
  end

  # Der Prozess wird mitten im Speichern abgeschossen: Seine Sitzung endet, die Zeile bleibt „begonnen“. Die
  # Sperre sagt sofort, dass niemand mehr daran arbeitet – auch bei einer Zeile von eben.
  def test_settle_is_unknown_after_the_process_of_the_save_died
    insert_row('started', place: here, alive_at: Time.now.to_i)
    assert_equal({ state: 'unknown' }, settle)
    assert_equal ['duplicate', false], attempt
  end

  # Ein unbekannter Fehler mitten im Lauf (500): Die Zeile sagt nicht weiter „begonnen“ – auch dort nicht, wo es
  # keine Sperre gibt und sonst das letzte Lebenszeichen zählte.
  def test_a_save_that_fails_leaves_no_row_that_says_busy
    error = assert_raises(RuntimeError) { save { raise 'mittendrin gescheitert' } }
    assert_equal 'mittendrin gescheitert', error.message
    assert_equal({ state: 'unknown' }, settle)

    without_locks do
      assert_raises(RuntimeError) { save(OTHER) { raise 'mittendrin gescheitert' } }
      assert_equal({ state: 'unknown' }, settle(OTHER))
    end
  end

  # Ebenso, wenn der Server die Anfrage von außen abbricht.
  def test_a_save_that_is_aborted_from_outside_leaves_no_row_that_says_busy
    without_locks do
      started = Queue.new
      thread = Thread.new do
        save do
          started << true
          sleep HOLD
        end
      end
      started.pop(timeout: WAIT)
      assert_equal({ state: 'busy' }, settle)
      thread.kill
      thread.join(WAIT)
      assert_equal({ state: 'unknown' }, settle)
    end
  end

  # --- Wo es keine Sperren gibt, entscheidet das letzte Lebenszeichen ---

  def test_without_locks_the_last_sign_of_life_decides
    without_locks do
      seen = nil
      save do
        on_another_connection { seen = settle }
        ANSWER
      end
      assert_equal [{ state: 'busy' }, 'done'], [seen, settle[:state]]

      limit = AttoWbs::SaveLog::PATIENCE.to_i
      now = Time.now.to_i
      { now => 'busy', now - limit + 30 => 'busy', now - limit - 1 => 'unknown', now + limit + 30 => 'unknown' }.each do |alive, state|
        AttoWbsSave.noted.delete_all
        insert_row('started', alive_at: alive)
        assert_equal({ state: state }, settle, "zuletzt gemeldet vor #{now - alive} s")
      end
    end
  end

  # Ein langes Speichern meldet sich vor jeder Änderung: Es gilt als laufend, solange es vorankommt – nicht nur
  # eine feste Zeit nach seinem Beginn.
  def test_a_long_save_without_a_lock_stays_alive_as_long_as_it_makes_progress
    without_locks do
      seen = []
      save do |alive|
        3.times do
          AttoWbsSave.noted.update_all(alive_at: Time.now.to_i - AttoWbs::SaveLog::PATIENCE.to_i - 1)
          AttoWbsSave.transaction { alive.call }
          on_another_connection { seen << settle[:state] }
        end
        ANSWER
      end
      assert_equal [%w[busy busy busy], 'done'], [seen, settle[:state]]
    end
  end

  # Bekam ein Speichern seine Sperre nicht (alle Plätze belegt, die Datenbank gestört), heißt „niemand hält sie“
  # nicht „abgebrochen“: Dann zählt auch auf einer Datenbank mit Sperren das letzte Lebenszeichen.
  def test_a_save_that_got_no_lock_is_judged_by_its_sign_of_life
    seen = nil
    AttoWbs::SaveLog.new(@project, @jsmith, TOKEN).once(nil) do
      on_another_connection { seen = settle }
      ANSWER
    end
    assert_equal [{ state: 'busy' }, 'done'], [seen, settle[:state]]
  end

  # Ebenso, wenn die Sperre auf einem anderen Server der Datenbank liegt (Galera): Der eigene sieht sie nicht.
  def test_a_lock_on_another_database_server_is_not_judged_from_here
    insert_row('started', place: 'anderer-knoten:3306', alive_at: Time.now.to_i)
    assert_equal({ state: 'busy' }, settle)
    AttoWbsSave.noted.update_all(alive_at: Time.now.to_i - AttoWbs::SaveLog::PATIENCE.to_i - 1)
    assert_equal({ state: 'unknown' }, settle)
  end

  # Zeitumstellung: Redmine schreibt Zeiten in Ortszeit, und in der doppelten Stunde läge der Beginn dann eine Stunde
  # daneben. Das letzte Lebenszeichen hängt nicht daran.
  def test_the_sign_of_life_does_not_depend_on_daylight_saving
    zone = ENV.fetch('TZ', nil)
    ENV['TZ'] = 'Europe/Berlin'
    without_locks do
      travel_to(Time.utc(2026, 10, 25, 0, 30)) { assert_equal({ state: 'void' }, settle) } # 02:30 Sommerzeit
      AttoWbsSave.noted.update_all(state: 'started')
      travel_to(Time.utc(2026, 10, 25, 0, 34)) { assert_equal({ state: 'busy' }, settle) } # 02:34, vier Minuten später
      travel_to(Time.utc(2026, 10, 25, 1, 32)) { assert_equal({ state: 'unknown' }, settle) } # 02:32 Winterzeit, eine Stunde und zwei Minuten später
    end
  ensure
    ENV['TZ'] = zone
  end

  # --- „Abgebrochen“ bleibt abgebrochen ---

  # Die Sperre ist fort (die Verbindung riss und kam neu), das Speichern läuft weiter, und jemand sieht nach. Ab da
  # darf es nichts mehr ändern: Seine nächste Transaktion bekommt GivenUp. Mit den Tickets und mit einer wirklich
  # gerissenen Verbindung prüft das atto_wbs_break_test.rb.
  def test_a_save_that_was_declared_aborted_is_told_before_its_next_change
    seen = nil
    steps = []
    assert_raises(AttoWbs::SaveLog::GivenUp) do
      unnoticed_save do |alive|
        AttoWbsSave.transaction { alive.call; steps << 1 }
        AttoWbsSave.transaction { alive.call; steps << 2 } # in derselben Sekunde: auch ein Zeichen ohne neuen Wert zählt
        on_another_connection { seen = settle }
        AttoWbsSave.transaction { alive.call; steps << 3 }
      end
    end
    assert_equal [{ state: 'unknown' }, [1, 2], { state: 'unknown' }], [seen, steps, settle]
  end

  # Während eine Änderung läuft, hält das Speichern seine Zeile fest. Wer dann nachsieht, wartet nicht und erklärt
  # auch nichts für abgebrochen: „läuft noch“. (Kennt die Datenbank kein SKIP LOCKED, wartet er das Ende der Änderung ab.)
  def test_settle_is_busy_while_a_change_is_being_written
    seen = nil
    answer = unnoticed_save do |alive|
      AttoWbsSave.transaction do
        alive.call
        on_another_connection { seen = settle }
      end
      AttoWbsSave.transaction { alive.call }
      ANSWER
    end
    assert_equal [{ state: 'busy' }, ANSWER, 'done'], [seen, answer, settle[:state]]
  end

  # Reißt das Netz, ohne dass die Datenbank es merkt, hält die alte Sitzung die Zeile noch lange fest. Die neue wartet
  # nicht darauf: Das Speichern endet, und die Karte sieht nach.
  def test_a_save_does_not_wait_for_its_own_lost_session
    changed = false
    while_the_row_is_held = lambda do |alive|
      while_another_connection_holds(row(AttoWbsSave.find_by(token: TOKEN))) do
        assert_raises(AttoWbs::SaveLog::GivenUp) { AttoWbsSave.transaction { alive.call; changed = true } }
        raise AttoWbs::SaveLog::GivenUp # wie der ChangeApplier: Es endet hier – auch das ohne zu warten
      end
    end
    assert_raises(AttoWbs::SaveLog::GivenUp) { save(&while_the_row_is_held) }
    assert_not changed
  end

  # Ging die Zeile bei einem Absturz der Datenbank verloren und bekam ein anderes Speichern ihre Nummer, gilt dessen
  # Zeile nicht als die eigene: Kein Lebenszeichen, und die Antwort landet nicht dort.
  def test_a_row_with_the_same_number_is_not_taken_for_the_own_one
    changed = false
    assert_raises(AttoWbs::SaveLog::GivenUp) do
      save do |alive|
        id = AttoWbsSave.find_by(token: TOKEN).id
        on_another_connection do
          AttoWbsSave.where(id: id).delete_all
          AttoWbsSave.create!(id: id, project_id: 1, user_id: 3, token: OTHER, state: 'started', begun_at: Time.now.to_i, alive_at: Time.now.to_i)
        end
        AttoWbsSave.transaction { alive.call; changed = true }
        ANSWER
      end
    end
    assert_equal [false, 'started', nil], [changed, *AttoWbsSave.where(token: OTHER).pick(:state, :answer)]
  end

  # Ältere Fassungen von MySQL/MariaDB kennen kein SKIP LOCKED: Dort wartet das Nachsehen auf die laufende Änderung –
  # und wird es ihm zu lang, heißt das „läuft noch“, nicht „Fehler“.
  def test_settle_is_busy_when_waiting_for_a_running_change_takes_too_long
    AttoWbs::Orphans.stubs(:skip_locked?).returns(false)
    unnoticed_save do
      AttoWbsSave.where(token: TOKEN).update_all(alive_at: 2.hours.ago.to_i)
      said = while_another_connection_holds(row(AttoWbsSave.find_by(token: TOKEN))) { with_short_lock_wait { settle } }
      assert_equal({ state: 'busy' }, said)
      ANSWER
    end
  end

  # Erklärt jemand das Speichern für abgebrochen, wenn es gerade alles geändert hat: Es bleibt dabei – der andere hat
  # am fertigen Stand gemessen. Die Antwort des Speicherns selbst stimmt trotzdem.
  def test_a_declared_abort_is_not_overwritten_by_a_late_answer
    answer = unnoticed_save do
      on_another_connection { assert_equal({ state: 'unknown' }, settle) }
      ANSWER
    end
    assert_equal [ANSWER, ['aborted'], { state: 'unknown' }], [answer, AttoWbsSave.noted.pluck(:state), settle]
  end

  # Umgekehrt: Die Antwort ist festgeschrieben, aber die Bestätigung der Datenbank ging verloren. Sie bleibt stehen.
  def test_a_remembered_answer_is_not_overwritten_when_its_confirmation_was_lost
    warnings
    lost = lambda do |close, *args|
      result = close.call(*args)
      raise ActiveRecord::ConnectionFailed, 'Antwort der Datenbank verloren' if args[1] == 'done'

      result
    end
    assert_equal(ANSWER, replacing(AttoWbs::SaveLog, :close, lost) { save { ANSWER } })
    assert_equal({ state: 'done', answer: PLAIN }, settle)
  end

  # Zufällige Abbrüche und Nachfragen zu beliebigen Zeiten. Was settle sagt, gilt: Nach „void“ gibt es keine Änderung,
  # nach „unknown“ und „done“ kommt keine mehr dazu, und am Ende heißt es nie „läuft noch“.
  def test_what_settle_says_holds_whatever_happens_to_the_save
    random = Random.new(4711)
    broken = Array.new(90) { |n| [n, *abort_somewhere(format('zufall-%016d', n), n, random)] }.reject do |_, _, said, before, after, final|
      kept = said == 'busy' || (said == 'void' ? after.zero? : before == after)
      kept && final != 'busy' && (final != 'void' || after.zero?) && (final != 'done' || after == 4)
    end
    assert_empty broken, '[Lauf, Abbruch, settle, Änderungen davor, danach, settle am Ende]'
  ensure
    AttoWbsFrameNode.delete_all
  end

  # --- Seit wann der Server davon weiß ---

  # Die neue Fassung lief, die Tabelle gab es noch nicht: Das Speichern hinterließ keine Spur. Danach kam die
  # Migration. „Nichts davon ist gespeichert“ wäre falsch.
  def test_a_save_from_before_the_table_was_made_is_not_void
    warnings
    sent = Time.now.utc.iso8601
    connection = ActiveRecord::Base.lease_connection
    migrate(connection, :down)
    assert_equal(ANSWER, save { ANSWER })
    migrate(connection, :up)
    assert_equal [{ state: 'unknown' }, { state: 'unknown' }], [settle(sent: sent), settle]
    assert_equal ['superseded', false], attempt # ungültig ist die Kennung trotzdem
    # Ebenso, wenn die Tabelle zwischendurch zurückgenommen wurde und neu entstand: Die alten Zeilen sind weg.
    save(OTHER) { ANSWER }
    migrate(connection, :down)
    migrate(connection, :up)
    assert_equal({ state: 'unknown' }, settle(OTHER, sent: sent))
    # Von einem Stand aus, den es erst (eine Stunde Reserve für die Uhren) nach der Tabelle gab, stimmt „void“.
    travel_to(2.hours.from_now) { assert_equal({ state: 'void' }, settle('n' * 20, sent: Time.now.utc.iso8601)) }
    assert_in_delta Time.now.to_i, AttoWbsSave.since, 60
  end

  # Läuft das spurlose Speichern noch, sagt es seine Sperre.
  def test_a_save_without_a_row_that_still_runs_is_busy
    saves_noted_since(Time.now)
    seen = nil
    AttoWbs::ApplyLock.hold(@project, @jsmith) { on_another_connection { seen = [settle, settle] } }
    assert_equal [[{ state: 'busy' }] * 2, { state: 'unknown' }], [seen, settle]
  end

  # Belegt ist „void“ nur von einem lesbaren Stand, der nach der Tabelle und nicht in der Zukunft liegt.
  def test_only_a_usable_time_after_the_table_was_made_proves_void
    freeze_time do
      saves_noted_since(10.days.ago)
      at = ->(time) { time.utc.iso8601 }
      { at.call(10.days.ago + 1.hour) => 'void', at.call(10.days.ago + 1.hour - 1) => 'unknown', at.call(Time.now) => 'void',
        at.call(1.hour.from_now) => 'void', at.call(1.hour.from_now + 1) => 'unknown', '2026-13-45T00:00:00Z' => 'unknown', '' => 'unknown',
        'x' * 100_000 => 'unknown', nil => 'unknown', 5 => 'unknown', {} => 'unknown' }.each_with_index do |(sent, state), n|
        assert_equal({ state: state }, settle(format('zeit-%016d', n), sent: sent), sent.to_s[0, 30])
      end
      AttoWbsSave.where(AttoWbsSave::MARKER).delete_all # nennt die Tabelle ihr Alter nicht mehr, belegt sie nichts
      assert_equal({ state: 'unknown' }, settle('ohne-angabe-00000001', sent: at.call(Time.now)))
    end
  end

  # --- Wessen Speichern es ist ---

  # Nicht angemeldete Personen teilen sich eine Nummer, aber nicht die Kennung: Jede sieht nur nach ihrem eigenen
  # Speichern. Eine Sperre gibt es für sie nicht; während es läuft und nach einem abgeschossenen Prozess zählt
  # das letzte Lebenszeichen.
  def test_guests_are_told_apart_by_their_token
    seen = nil
    save(TOKEN, @guest) do
      on_another_connection { seen = [settle(TOKEN, @guest), settle(OTHER, @guest)] }
      ANSWER
    end
    assert_equal [{ state: 'busy' }, { state: 'void' }], seen
    assert_equal({ state: 'done', answer: PLAIN }, settle(TOKEN, @guest))
  end

  # Zwischen Speichern und Nachsehen hat sich im selben Browser jemand anderes angemeldet: Die Kennung ist schon
  # vergeben. „Nichts davon ist gespeichert“ wäre falsch; die Antwort gehört aber der anderen Person – also
  # „unbekannt“, und solange deren Speichern läuft, „läuft noch“.
  def test_another_person_with_the_same_token_is_never_told_that_nothing_was_saved
    dlopper = User.find(3)
    seen = nil
    save do
      on_another_connection { seen = settle(TOKEN, dlopper) }
      ANSWER
    end
    assert_equal [{ state: 'busy' }, { state: 'unknown' }], [seen, settle(TOKEN, dlopper)]
    assert_equal ['duplicate', false], attempt(TOKEN, dlopper)
    assert_equal({ state: 'done', answer: PLAIN }, settle)
  end

  # --- Wenn die Datenbank beim Merken streikt ---

  # Die Antwort lässt sich nicht merken: Das Speichern ist gelungen und bleibt es; settle sagt „unbekannt“.
  def test_a_save_whose_answer_cannot_be_remembered_still_succeeds
    logged = warnings
    refuse = ->(_finish, *_args) { raise ActiveRecord::StatementInvalid, 'Platte voll' }
    assert_equal(ANSWER, replacing(AttoWbs::SaveLog, :close, refuse) { save { ANSWER } })
    assert_equal({ state: 'unknown' }, settle)
    assert_equal 1, logged.count { |text| text.include?('attoWBS') && text.include?('Platte voll') }
  end

  # Auch wenn danach gar nichts mehr zu schreiben ist: Die Zeile bleibt „begonnen“, und niemand hält die Sperre.
  def test_a_save_whose_row_cannot_be_written_any_more_still_succeeds
    warnings
    refuse = ->(_finish, *_args) { raise ActiveRecord::StatementInvalid, 'Platte voll' }
    said = replacing(AttoWbs::SaveLog, :close, refuse) { replacing(AttoWbs::SaveLog, :stop, refuse) { save { ANSWER } } }
    assert_equal ANSWER, said
    assert_equal [['started'], { state: 'unknown' }], [AttoWbsSave.noted.pluck(:state), settle]
  end

  # Eine riesige Antwort wird nicht aufgehoben. Der Browser hat sie bekommen oder sieht am Stand nach.
  def test_a_huge_answer_is_not_remembered
    logged = warnings
    huge = { results: [{ key: 'i1', status: 'rejected', errors: ['x' * (AttoWbs::SaveLog::MAX_ANSWER + 1)] }] }
    assert_same(huge, save { huge })
    assert_equal [{ state: 'unknown' }, nil], [settle, AttoWbsSave.noted.pick(:answer)]
    assert_equal 1, logged.count { |text| text.include?('zu groß') }
  end

  # Eine verstümmelte Antwort ist keine: „unbekannt“ statt eines Fehlers bei jeder Nachfrage.
  def test_an_unreadable_answer_is_unknown
    warnings
    ['{"results":[{"key":"i1', '', nil].each do |text|
      AttoWbsSave.noted.delete_all
      insert_row('done').update_columns(answer: text)
      assert_equal({ state: 'unknown' }, settle, text.inspect)
    end
  end

  # Lässt sich schon der Beginn nicht festhalten, läuft das Speichern nicht los: settle könnte sonst später
  # „nichts davon ist gespeichert“ sagen, obwohl es gespeichert ist. Der Fehler (500) lässt den Ausgang offen,
  # und nachgesehen stimmt: Es ist nichts gespeichert.
  def test_a_save_whose_begin_cannot_be_noted_does_not_run
    ran = false
    AttoWbsSave.stubs(:create!).raises(ActiveRecord::StatementInvalid, 'Platte voll')
    assert_raises(ActiveRecord::StatementInvalid) { save { ran = true } }
    AttoWbsSave.unstub(:create!)
    assert_equal [false, { state: 'void' }], [ran, settle]
  end

  # Fehlt die Tabelle (die neue Fassung läuft, die Migration noch nicht), geht das Speichern weiter wie bisher,
  # und settle weiß es nicht besser: „läuft noch“, solange die Sperre gehalten wird, sonst „unbekannt“.
  def test_without_the_table_saving_works_as_before
    warnings
    connection = ActiveRecord::Base.lease_connection
    connection.rename_table(:atto_wbs_saves, :atto_wbs_saves_weg)
    AttoWbsSave.reset_column_information
    connection.schema_cache.clear!
    seen = nil
    answer = save do
      on_another_connection { seen = settle }
      ANSWER
    end
    assert_equal [ANSWER, { state: 'busy' }, { state: 'unknown' }], [answer, seen, settle]
    assert_nil AttoWbs::SaveLog.sweep
  ensure
    connection.rename_table(:atto_wbs_saves_weg, :atto_wbs_saves)
    AttoWbsSave.reset_column_information
    connection.schema_cache.clear!
  end

  # --- Aufräumen ---

  # Frühestens nach 30 Tagen: Für eine weggeräumte Zeile sagte settle „nichts gespeichert“. Der Browser glaubt das
  # nur bis zu 14 Tage nach dem Senden; danach misst er am Stand.
  def test_rows_are_swept_after_thirty_days_and_never_earlier
    assert_equal 30.days, AttoWbs::SaveLog::KEEP
    now = Time.now.to_i
    freeze_time do
      now = Time.now.to_i
      ages = { 'a' => 30.days + 1, 'b' => 30.days, 'c' => 30.days - 1, 'd' => 14.days, 'e' => 0 }
      ages.each { |letter, age| insert_row(%w[done void started].sample, token: letter * 16, begun_at: now - age.to_i) }
      AttoWbs::SaveLog.sweep
      assert_equal 1.year.ago.to_i, AttoWbsSave.since, 'seit wann es die Tabelle gibt, bleibt stehen'
      assert_equal %w[b c d e], AttoWbsSave.noted.pluck(:token).map(&:first).sort
    end
  end

  # Auch bei vielen Zeilen: Gekappt wird, wie viel ein Speichern wegräumt – nie, was es stehen lassen muss.
  def test_a_sweep_takes_a_limited_portion_and_only_old_rows
    old = Time.now.to_i - AttoWbs::SaveLog::KEEP.to_i - 60
    young = Time.now.to_i - AttoWbs::SaveLog::KEEP.to_i + 60
    rows = ->(count, begun, prefix) { Array.new(count) { |n| { project_id: 1, user_id: 2, token: format("#{prefix}%016d", n), state: 'done', begun_at: begun } } }
    AttoWbsSave.insert_all(rows.call(25, old, 'alt') + rows.call(40, young, 'jung'))
    stub_const(AttoWbs::SaveLog, :SWEEP, 10) do
      left = Array.new(4) do
        AttoWbs::SaveLog.sweep
        AttoWbsSave.where(begun_at: old).count
      end
      assert_equal [15, 5, 0, 0], left
    end
    assert_equal 40, AttoWbsSave.noted.count
  end

  def test_a_sweep_does_not_wait_for_a_locked_row
    old = Time.now.to_i - AttoWbs::SaveLog::KEEP.to_i - 60
    held = insert_row('done', token: 'h' * 16, begun_at: old)
    insert_row('done', token: 'f' * 16, begun_at: old)
    while_another_connection_holds(row(held)) { AttoWbs::SaveLog.sweep }
    assert_equal ['h' * 16], AttoWbsSave.noted.pluck(:token)
  end

  def test_an_error_while_sweeping_is_only_logged
    logged = warnings
    AttoWbs::Orphans.stubs(:delete).raises(ActiveRecord::StatementInvalid, 'gestört')
    assert_nil AttoWbs::SaveLog.sweep
    assert_equal 1, logged.count { |text| text.include?('gestört') }
  end

  private

  OTHER = 'f' * 32
  # Was beim Wettlauf herauskommen darf: [settle, Speichern].
  RACE = [
    ['void', 'superseded'],  # settle war zuerst da
    ['busy', 'done'],        # das Speichern war zuerst da und lief noch
    ['done', 'done']         # … und war schon fertig
  ].freeze
  # Ein Abbruch von außen, den kein gewöhnliches rescue fängt.
  Aborted = Class.new(Exception) # rubocop:disable Lint/InheritException
  private_constant :OTHER, :RACE, :Aborted

  def log(token = TOKEN, user = @jsmith)
    AttoWbs::SaveLog.new(@project, user, token)
  end

  # Ein Speichern, wie der Controller es ausführt: unter der Sperre.
  def save(token = TOKEN, user = @jsmith, &block)
    AttoWbs::ApplyLock.hold(@project, user) { |place| log(token, user).once(place, &block) }
  end

  def settle(token = TOKEN, user = @jsmith, **sent)
    log(token, user).settle(*sent.values)
  end

  # Versucht ein Speichern: [Grund der Ablehnung oder 'done', ob es lief].
  def attempt(token = TOKEN, user = @jsmith)
    ran = false
    save(token, user) do
      ran = true
      ANSWER
    end
    ['done', ran]
  rescue AttoWbs::SaveLog::Taken => e
    [e.reason, ran]
  end

  # Lässt diese Verbindung höchstens eine Sekunde auf eine Sperre warten.
  def with_short_lock_wait
    connection = ActiveRecord::Base.lease_connection
    postgres = connection.adapter_name.match?(/postg/i)
    connection.execute(postgres ? "SET lock_timeout = '1s'" : 'SET SESSION innodb_lock_wait_timeout = 1')
    yield
  ensure
    connection.execute(postgres ? 'RESET lock_timeout' : 'SET SESSION innodb_lock_wait_timeout = DEFAULT')
  end

  # Ein Speichern, dessen Sperre niemand mehr findet, obwohl es läuft.
  def unnoticed_save(&block)
    log.once(here, &block)
  end

  # Ein Speichern mit vier Änderungen, das an zufälliger Stelle abgebrochen wird (oder nicht), und eine Nachfrage zu
  # zufälliger Zeit: [Abbruch, settle, Änderungen in diesem Augenblick, Änderungen am Ende, settle am Ende].
  def abort_somewhere(token, number, random)
    mode = %i[kill raise std none][number % 4]
    frame = 1_000_000 + number
    writer = Thread.new do
      ActiveRecord::Base.connection_pool.with_connection do
        save(token) do |alive|
          4.times { |n| AttoWbsFrameNode.transaction { alive.call; AttoWbsFrameNode.create!(frame_id: frame, kind: 'issue', ref_id: n + 1) } }
          { results: [] }
        end
      end
    rescue AttoWbs::SaveLog::Taken, AttoWbs::SaveLog::GivenUp
      nil
    end
    writer.report_on_exception = false
    aborter = Thread.new(random.rand * 0.025) do |delay|
      sleep delay
      case mode
      when :kill then writer.kill
      when :raise then writer.raise(Aborted, 'abgebrochen')
      when :std then writer.raise(Timeout::Error, 'abgebrochen')
      end
    end
    sleep(random.rand * 0.03)
    said = Timeout.timeout(WAIT) { settle(token)[:state] }
    before = AttoWbsFrameNode.where(frame_id: frame).count
    aborter.join(WAIT)
    begin
      writer.join(WAIT)
    rescue Aborted, StandardError
      nil # der Abbruch selbst
    end
    [mode, said, before, AttoWbsFrameNode.where(frame_id: frame).count, final_state(token)]
  end

  # Was settle sagt, wenn alles vorbei ist. Nach einem Abbruch heißt es noch einen Augenblick „läuft noch“, bis die
  # Datenbank das Ende der geschlossenen Sitzung bemerkt hat (gemessen: siehe apply_lock_test.rb, assert_lock_gone).
  def final_state(token)
    deadline = Process.clock_gettime(Process::CLOCK_MONOTONIC) + 5
    loop do
      state = Timeout.timeout(WAIT) { settle(token)[:state] }
      return state if state != 'busy' || Process.clock_gettime(Process::CLOCK_MONOTONIC) > deadline

      sleep 0.01
    end
  end

  # Führt die Migration der Tabelle aus.
  def migrate(connection, direction)
    require File.expand_path('../../db/migrate/003_create_atto_wbs_saves', __dir__)
    ActiveRecord::Migration.suppress_messages { CreateAttoWbsSaves.new.exec_migration(connection, direction) }
    AttoWbsSave.reset_column_information
    connection.schema_cache.clear!
  end

  # Eine Zeile, wie sie ein anderer Prozess anlegt. Ohne weitere Angaben alt und ohne Sperre.
  def insert_row(state, token: TOKEN, place: nil, begun_at: Time.now.to_i - 3600, alive_at: begun_at)
    AttoWbsSave.create!(project_id: 1, user_id: 2, token: token, state: state, place: place, begun_at: begun_at, alive_at: alive_at)
  end

  # Der Ort, an dem hier genommene Sperren liegen.
  def here
    AttoWbs::ApplyLock.hold(@project, User.find(3)) { |place| place } or flunk 'Hier gibt es keine Sperre'
  end

  # Wie auf einer anderen Datenbank oder mit advisory_locks: false.
  def without_locks
    AttoWbs::ApplyLock.stubs(:lock_for).returns(nil)
    yield
  ensure
    AttoWbs::ApplyLock.unstub(:lock_for)
  end

  # Lässt settle und ein Speichern achtzigmal zugleich los, jedes auf seiner Verbindung: [[settle, Speichern], …].
  # Beide warten aufeinander und legen dann los, abwechselnd mit einem winzigen Vorsprung für den einen oder den
  # anderen: So kommt jeder mal zuerst an. (Ohne die Sperre des Speicherns: Sie zu nehmen kostete es jedes Mal den Sieg.)
  # around umschließt die Arbeit jeder der beiden Verbindungen.
  def race(&around)
    around ||= ->(run) { run.call }
    count = 80
    start = Concurrent::CyclicBarrier.new(2)
    work = lambda do |side, step|
      Thread.new do
        ActiveRecord::Base.connection_pool.with_connection do
          around.call(lambda do
            Array.new(count) do |n|
              start.wait(WAIT)
              sleep(rand * 0.002) if n % 2 == side
              step.call(format('wettlauf-%016d', n))
            end
          end)
        end
      ensure
        ActiveRecord::Base.connection_pool.release_connection
      end
    end
    settling = work.call(0, ->(token) { settle(token)[:state] })
    saving = work.call(1, ->(token) { attempt_without_lock(token) })
    outcomes = [settling.value, saving.value]
    # Jede Zeile sagt dasselbe wie die beiden Ausgänge.
    assert_equal outcomes.last.map { |saved| saved == 'done' ? 'done' : 'void' },
                 AttoWbsSave.where('token LIKE ?', 'wettlauf-%').order(:token).pluck(:state)
    outcomes.transpose
  end

  def attempt_without_lock(token)
    log(token).once(nil) { ANSWER }
    'done'
  rescue AttoWbs::SaveLog::Taken => e
    e.reason
  end

  # Genau einer gewinnt jedes Mal, und jeder gewinnt mindestens einmal: Sonst wäre es kein Wettlauf gewesen.
  def assert_a_fair_race(outcomes)
    assert_equal 80, outcomes.size
    assert_empty outcomes.uniq - RACE
    assert_equal %w[done superseded], outcomes.map(&:last).uniq.sort
  end

  # Sammelt, was ab jetzt als Warnung ins Protokoll geht.
  def warnings
    logged = []
    Rails.logger.stubs(:warn).with { |text| logged << text }
    logged
  end
end
