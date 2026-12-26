# frozen_string_literal: true

require File.expand_path('../test_helper', __dir__)

# AttoWbs::ApplyLock hält fest, dass für eine Person in einem Projekt gerade ein apply läuft – mit einer
# Sperre der Datenbank-Sitzung, die mit der Sitzung endet. Jeder apply läuft hier auf einer eigenen,
# echten Verbindung (eigener Thread); gefragt wird von der Verbindung des Tests aus. Darum laufen diese
# Tests nicht in einer Transaktion (siehe AttoWbsSecondConnection).
class AttoWbsApplyLockTest < ActiveSupport::TestCase
  include AttoWbsTestHelper
  include AttoWbsSecondConnection

  self.use_transactional_tests = false

  def setup
    @project = Project.find(1)
    @jsmith = User.find(2)
    @running = []
  end

  def teardown
    @running.each do |thread, finish|
      finish << :go
      thread.join(WAIT)
    end
    # Bliebe in einem Test doch eine Sperre an einer Verbindung im Vorrat hängen, träfe sie sonst alle
    # folgenden: Freie Verbindungen enden hier, und mit ihnen ihre Sitzungen.
    pool = ActiveRecord::Base.connection_pool
    pool.release_connection
    pool.connections.each { |connection| connection.throw_away! unless connection.in_use? }
  end

  def test_busy_while_an_apply_of_the_same_person_runs_in_this_project
    assert_not busy?
    thread, finish = start_apply
    assert busy?
    finish << :go
    thread.join(WAIT)
    assert_not busy?
  end

  def test_not_busy_for_another_project_or_another_person
    start_apply
    assert busy?
    assert_not busy?(Project.find(2), @jsmith)
    assert_not busy?(Project.find(3), @jsmith), 'ein Unterprojekt ist eine andere Karte'
    assert_not busy?(@project, User.find(3))
    assert_not busy?(@project, User.find(1))
  end

  # Der apply liefert, was sein Block liefert, und gilt bis zu seinem Ende als laufend – wie auch immer
  # er endet: fertig oder mit einem Fehler.
  def test_an_apply_counts_as_running_until_it_ends_with_or_without_an_error
    seen = nil
    value = AttoWbs::ApplyLock.hold(@project, @jsmith) do
      on_another_connection { seen = busy? }
      :fertig
    end
    assert_equal [:fertig, true, false], [value, seen, busy?]

    seen = nil
    error = assert_raises(RuntimeError) do
      AttoWbs::ApplyLock.hold(@project, @jsmith) do
        on_another_connection { seen = busy? }
        raise 'mittendrin gescheitert'
      end
    end
    assert_equal ['mittendrin gescheitert', true], [error.message, seen]
    assert_lock_gone # nach einem Fehler schließt hold die Verbindung
  end

  # Die Anfrage wird abgebrochen (der Server beendet ihren Thread): Die Sperre geht mit.
  def test_not_busy_after_an_apply_that_was_aborted
    thread, = start_apply
    assert busy?
    thread.kill
    thread.join(WAIT)
    assert_lock_gone
  end

  # Der Prozess wird abgeschossen: Die Sitzung der Datenbank endet, ohne dass jemand etwas freigibt. Die
  # Sperre endet mit ihr – ein ewiges „arbeitet noch“ gibt es nicht. Hier beendet die Datenbank die
  # Sitzung; der apply merkt es erst beim Freigeben, und das wird kein Fehler der Anfrage.
  def test_not_busy_after_the_session_of_an_apply_died
    thread, finish, session = start_apply { ActiveRecord::Base.with_connection { |connection| session_of(connection) } }
    assert busy?
    kill_session(session)
    assert eventually { !busy? }, 'die Sperre hat das Ende ihrer Sitzung überlebt'
    finish << :go
    thread.join(WAIT)
    assert_nil thread.value # kein Fehler aus dem apply
    # Die Verbindungen im Vorrat sind danach brauchbar: Der nächste apply läuft und gibt wieder frei.
    other, done = start_apply
    assert busy?
    done << :go
    other.join(WAIT)
    assert_not busy?
  end

  # Zwei apply derselben Person zugleich (zwei Fenster, oder die Karte schickt nach einer abgelaufenen
  # Wartezeit erneut): Keiner wartet auf den anderen, keiner sperrt den anderen aus. „Arbeitet noch“ gilt,
  # bis beide fertig sind – wer nachsieht, kann nicht wissen, auf wessen Ergebnis er wartet.
  def test_two_applies_of_the_same_person_run_side_by_side_and_it_is_busy_until_both_are_done
    first, finish_first = start_apply
    second, finish_second = start_apply
    assert busy?
    finish_first << :go
    first.join(WAIT)
    assert busy?, 'der zweite läuft noch'
    finish_second << :go
    second.join(WAIT)
    assert_not busy?
  end

  # Auf MySQL/MariaDB hat eine Person je Projekt eine feste Zahl von Plätzen (dort gibt es nur ausschließende
  # Sperren). Sind alle belegt, läuft ein weiterer apply trotzdem – ohne eigenen Platz, er sperrt niemanden
  # aus und wartet auf niemanden. Auf PostgreSQL gibt es die Grenze nicht.
  def test_more_applies_at_once_than_there_are_places_still_run
    stub_const(AttoWbs::ApplyLock::Named, :SLOTS, 2) do
      threads = Array.new(3) { start_apply }
      assert busy?
      threads.each do |thread, finish|
        finish << :go
        thread.join(WAIT)
      end
      assert_not busy?
    end
  end

  # Lässt sich die Sperre nicht freigeben (die Verbindung ist gestört), darf ihre Verbindung nicht mit der
  # Sperre zurück in den Vorrat – dort hielte sie sie, bis der Prozess endet. Sie wird geschlossen, und
  # die Sperre endet mit ihrer Sitzung. Der apply selbst ist gelungen und bleibt es.
  def test_a_lock_that_cannot_be_released_ends_with_its_connection
    logged = warnings
    used = seen = nil
    value = replacing(lock_class, :release, ->(_release) { raise ActiveRecord::StatementInvalid, 'Verbindung gestört' }) do
      AttoWbs::ApplyLock.hold(@project, @jsmith) do
        ActiveRecord::Base.with_connection { |connection| used = connection }
        on_another_connection { seen = busy? }
        :fertig
      end
    end
    assert_equal [:fertig, true], [value, seen]
    assert_lock_gone
    assert_not_includes ActiveRecord::Base.connection_pool.connections, used
    assert_equal 1, logged.count { |text| text.include?('nicht freigegeben') && text.include?('Verbindung gestört') }
    assert_equal 2, User.where(id: 2).pick(:id) # die Verbindungen im Vorrat sind brauchbar
  end

  # Dasselbe, wenn das Freigeben selbst abgebrochen wird (der Server beendet die Anfrage nach einer
  # Wartezeit): Was den apply abbricht, kommt durch – und die Sperre bleibt trotzdem nicht stehen.
  def test_a_release_that_is_interrupted_ends_the_lock_with_its_connection
    interrupt = Class.new(Exception) # rubocop:disable Lint/InheritException
    replacing(lock_class, :release, ->(_release) { raise interrupt, 'abgebrochen' }) do
      assert_raises(interrupt) { AttoWbs::ApplyLock.hold(@project, @jsmith) { :fertig } }
    end
    assert_lock_gone
  end

  # Scheitert schon das Nehmen der Sperre, läuft der apply ohne sie – ein Fehler der Anfrage wird daraus
  # nicht. Steht dabei nicht fest, ob die Sitzung die Sperre doch bekommen hat (die Antwort der Datenbank
  # ging verloren), wird die Verbindung ebenfalls geschlossen.
  def test_an_apply_runs_without_the_lock_when_taking_it_fails
    logged = warnings
    lost = lambda do |acquire|
      acquire.call
      raise ActiveRecord::StatementInvalid, 'Antwort ging verloren'
    end
    gone = nil
    value = replacing(lock_class, :acquire, lost) do
      AttoWbs::ApplyLock.hold(@project, @jsmith) do
        # Schon während der apply läuft, hält niemand mehr die Sperre (siehe assert_lock_gone).
        on_another_connection { gone = eventually { !busy? } }
        User.where(id: 2).pick(:id)
      end
    end
    assert_equal [2, true, false], [value, gone, busy?]
    assert_equal 1, logged.count { |text| text.include?('nicht bekommen') && text.include?('Antwort ging verloren') }
  end

  # Die Sperre ist genommen, und genau da endet der apply mit einer Ausnahme – noch bevor sein Block
  # beginnt. Dann weiß niemand mehr von der Sperre, um sie freizugeben: Ihre Verbindung darf nicht mit ihr
  # zurück in den Vorrat (dort hielte sie sie, bis sie endet, auch über weitere apply hinweg).
  def test_an_abort_right_after_the_lock_is_taken_does_not_leave_it_on_a_pooled_connection
    abort = Class.new(Exception) # rubocop:disable Lint/InheritException
    entered = false
    trace = TracePoint.new(:return) do |point|
      next unless point.method_id == :take && point.self == AttoWbs::ApplyLock

      trace.disable
      raise abort, 'abgebrochen'
    end
    assert_raises(abort) do
      trace.enable
      AttoWbs::ApplyLock.hold(@project, @jsmith) { entered = true }
    ensure
      trace.disable
    end
    assert_not entered
    assert_lock_gone
    seen = nil
    on_another_connection { seen = busy? }
    assert_not seen
    # Der nächste apply läuft wie gewohnt und gibt wieder frei.
    assert_equal :fertig, AttoWbs::ApplyLock.hold(@project, @jsmith) { :fertig }
    assert_not busy?
  end

  # Ein Abbruch von außen (der Server beendet die Anfrage mit Thread#raise) trifft den Augenblick, in dem
  # der Block gerade fertig ist. Er darf nicht zwischen den Block und das Freigeben fallen: Wo apply
  # die Sperre nimmt und freigibt, kommt ein solcher Abbruch erst an, wenn auf die Datenbank gewartet
  # wird – und dort ist für ihn gesorgt (die Verbindung wird geschlossen). Der Abbruch selbst kommt durch.
  def test_an_abort_arriving_as_the_block_ends_does_not_get_between_the_block_and_the_release
    abort = Class.new(Exception) # rubocop:disable Lint/InheritException
    done = false
    trace = TracePoint.new(:line) do |point|
      next unless done && point.method_id == :hold && point.self == AttoWbs::ApplyLock

      trace.disable
      Thread.current.raise(abort, 'abgebrochen')
    end
    assert_raises(abort) do
      trace.enable
      AttoWbs::ApplyLock.hold(@project, @jsmith) { done = true }
    ensure
      trace.disable
    end
    assert done
    assert_lock_gone
    seen = nil
    on_another_connection { seen = busy? }
    assert_not seen
    assert_equal :fertig, AttoWbs::ApplyLock.hold(@project, @jsmith) { :fertig }
    assert_not busy?
  end

  # Der Abbruch trifft Rails, während es eine Transaktion beginnt: Die Datenbank hat sie schon offen, Rails weiß noch
  # nichts davon und nimmt sie nicht zurück. Diese Verbindung darf nicht in den Vorrat – sie hielte ihre Zeilen fest,
  # und wer danach auf ihr etwas schreibt, schriebe es in eine Transaktion, die niemand festschreibt. Das gilt auch
  # für nicht angemeldete Personen und ohne Sperre.
  def test_a_connection_with_a_transaction_rails_lost_track_of_does_not_go_back_to_the_pool
    abort = Class.new(Exception) # rubocop:disable Lint/InheritException
    leak = lambda do |user|
      trace = TracePoint.new(:return) do |point|
        next unless %i[begin_db_transaction begin_isolated_db_transaction].include?(point.method_id)

        trace.disable
        raise abort, 'abgebrochen'
      end
      used = nil
      assert_raises(abort) do
        AttoWbs::ApplyLock.hold(@project, user) do
          ActiveRecord::Base.with_connection { |connection| used = connection }
          trace.enable
          AttoWbsFrameNode.transaction { AttoWbsFrameNode.create!(frame_id: 1_000_001, kind: 'issue', ref_id: 1) }
        end
      ensure
        trace.disable
      end
      used
    end
    kept = ->(connection) { ActiveRecord::Base.connection_pool.connections.include?(connection) }
    pooled = [kept.call(leak.call(@jsmith)), kept.call(leak.call(User.anonymous))]
    AttoWbs::ApplyLock.stubs(:lock_for).returns(nil)
    pooled << kept.call(leak.call(@jsmith))
    assert_equal [false, false, false], pooled, 'mit Sperre, nicht angemeldet, ohne Sperre'
  end

  # Dasselbe mit Abbrüchen zu beliebigen Zeiten: Keiner hinterlässt eine offene Transaktion.
  def test_no_abort_leaves_an_open_transaction_behind
    abort = Class.new(Exception) # rubocop:disable Lint/InheritException
    random = Random.new(99)
    left = Array.new(80) do |n|
      started = Queue.new
      worker = Thread.new do
        ActiveRecord::Base.connection_pool.with_connection do
          AttoWbs::ApplyLock.hold(@project, n.even? ? @jsmith : User.anonymous) do
            started << true
            20.times { |ref| AttoWbsFrameNode.create!(frame_id: 1_000_002 + n, kind: 'issue', ref_id: ref + 1) }
          end
        end
      rescue abort, StandardError
        nil
      end
      started.pop(timeout: WAIT)
      sleep(random.rand * 0.015)
      n % 3 == 0 ? worker.kill : worker.raise(n % 3 == 1 ? abort : Timeout::Error, 'abgebrochen')
      worker.join(WAIT)
      open_transactions
    end
    assert_equal 0, left.last, "offen nach den Abbrüchen: #{left.inspect}"
  ensure
    AttoWbsFrameNode.delete_all
  end

  # Im Block gilt ein Abbruch von außen sofort, wie überall sonst.
  def test_an_abort_from_outside_reaches_the_block_at_once
    abort = Class.new(Exception) # rubocop:disable Lint/InheritException
    after = false
    assert_raises(abort) do
      AttoWbs::ApplyLock.hold(@project, @jsmith) do
        Thread.current.raise(abort, 'abgebrochen')
        after = true
      end
    end
    assert_not after
    assert_lock_gone
  end

  # Rails wirft eine Verbindung selbst weg, wenn eine Transaktion auf ihr nicht zu Ende kam (die Verbindung
  # reißt beim COMMIT oder ROLLBACK). Ihre Sitzung ist dann zu Ende und die Sperre mit ihr – freizugeben
  # gibt es nichts. Eine Anweisung auf der weggeworfenen Verbindung baute sie nur neu auf: eine Sitzung, die
  # zu keinem Vorrat gehört und offen bliebe, bis jemand das Objekt einsammelt.
  def test_a_connection_rails_threw_away_inside_the_block_is_left_alone
    logged = warnings
    pool = ActiveRecord::Base.connection_pool
    used = nil
    value = AttoWbs::ApplyLock.hold(@project, @jsmith) do
      ActiveRecord::Base.with_connection { |connection| used = connection }
      used.throw_away! # wie TransactionManager#within_new_transaction nach einer unvollständigen Transaktion
      User.where(id: 2).pick(:id) # der apply arbeitet auf einer anderen Verbindung weiter
    end
    assert_equal [2, false, false], [value, pool.connections.include?(used), used.connected?]
    assert_lock_gone
    assert_empty logged
  ensure
    used&.disconnect!
  end

  # PostgreSQL führt den Schlüssel der Sperre – eine Zahl mit Vorzeichen – in zwei Hälften ohne Vorzeichen.
  # Gefunden wird die Sperre von einer anderen Sitzung aus mit jedem Schlüssel, auch mit einem negativen.
  # (MySQL/MariaDB kennen nur Namen; dort gilt dasselbe für zwei beliebige.)
  def test_the_lock_is_found_whatever_the_sign_of_its_key
    texts = (1..200).map { |n| "probe/#{n}" }
    keys = texts.index_with { |text| Digest::SHA256.digest(text).unpack1('q>') }
    chosen = [texts.find { |text| keys[text].negative? }, texts.find { |text| keys[text].positive? }]
    assert_equal 2, chosen.compact.uniq.size
    kind = lock_class
    ActiveRecord::Base.with_connection do |connection|
      chosen.each do |text|
        lock = kind.new(connection, text)
        seen = nil
        assert_equal [false, true], [lock.held?, lock.acquire]
        on_another_connection { ActiveRecord::Base.with_connection { |other| seen = kind.new(other, text).held? } }
        assert_equal [true, true, false], [seen, lock.release, lock.held?], text
      end
    end
  end

  # Rails merkt sich innerhalb einer Anfrage die Antworten auf gleiche Abfragen. Für die Frage nach der
  # Sperre gilt das nicht.
  def test_the_query_cache_does_not_answer_with_an_old_state
    ActiveRecord::Base.cache do
      assert_not busy?
      thread, finish = start_apply
      assert busy?
      finish << :go
      thread.join(WAIT)
      assert_not busy?
    end
  end

  # Andere Datenbanken kennen solche Sperren nicht, und hinter einem Verteiler, der Sitzungen teilt
  # (PgBouncer im Transaktionsmodus), schaltet man sie ab (advisory_locks: false in database.yml): Dort
  # gibt es kein „arbeitet noch“ – wie früher –, und apply läuft unverändert.
  def test_never_busy_on_other_databases_or_with_advisory_locks_switched_off
    database = Struct.new(:adapter_name, :advisory_locks_enabled?)
    assert_nil AttoWbs::ApplyLock.lock_for(database.new('SQLite', true), @project, @jsmith)
    assert_nil AttoWbs::ApplyLock.lock_for(database.new('SQLServer', true), @project, @jsmith)
    assert_nil AttoWbs::ApplyLock.lock_for(database.new('PostgreSQL', false), @project, @jsmith)
    assert_nil AttoWbs::ApplyLock.lock_for(database.new('Mysql2', false), @project, @jsmith)
    assert_kind_of AttoWbs::ApplyLock::Shared, AttoWbs::ApplyLock.lock_for(database.new('PostgreSQL', true), @project, @jsmith)
    assert_kind_of AttoWbs::ApplyLock::Shared, AttoWbs::ApplyLock.lock_for(database.new('PostGIS', true), @project, @jsmith)
    %w[Mysql2 Trilogy].each do |adapter|
      assert_kind_of AttoWbs::ApplyLock::Named, AttoWbs::ApplyLock.lock_for(database.new(adapter, true), @project, @jsmith)
    end

    AttoWbs::ApplyLock.stubs(:lock_for).returns(nil)
    seen = nil
    statements = statements_of do
      value = AttoWbs::ApplyLock.hold(@project, @jsmith) do
        seen = busy?
        :fertig
      end
      assert_equal :fertig, value
    end
    assert_equal false, seen
    assert_empty statements
  end

  # Der apply erfährt, wo seine Sperre liegt, und wer später nachsieht, fragt nach genau dieser: Nur auf demselben
  # Datenbank-Server heißt „niemand hält sie“ auch „er läuft nicht mehr“. Sonst lautet die Antwort nil – es lässt
  # sich nicht sagen: Er hat keine Sperre, sie liegt woanders, hier gibt es keine, oder die Frage scheitert.
  def test_running_tells_only_what_can_be_told_from_here
    warnings
    running = ->(place, user = @jsmith) { AttoWbs::ApplyLock.running?(@project, user, place) }
    seen = nil
    place = AttoWbs::ApplyLock.hold(@project, @jsmith) do |here|
      on_another_connection { seen = [running.call(here), running.call('anderswo:3306'), running.call(nil), running.call(here, nil)] }
      here
    end
    assert_predicate place, :present?
    assert_equal [true, nil, nil, nil], seen
    assert_equal [false, nil, nil], [running.call(place), running.call('anderswo:3306'), running.call(nil)]
    lock_class.any_instance.stubs(:held?).raises(ActiveRecord::StatementInvalid, 'permission denied')
    assert_nil running.call(place)
    AttoWbs::ApplyLock.stubs(:lock_for).returns(nil)
    assert_nil running.call(place)
    assert_nil(AttoWbs::ApplyLock.hold(@project, @jsmith) { |here| here })
  end

  # Ohne Sperre – alle Plätze belegt – nennt der apply keinen Ort: Ob er läuft, sagt dann niemandes Sperre.
  def test_an_apply_without_a_place_of_its_own_names_none
    stub_const(AttoWbs::ApplyLock::Named, :SLOTS, 1) do
      start_apply
      place = AttoWbs::ApplyLock.hold(@project, @jsmith) { |here| here }
      mysql = ActiveRecord::Base.with_connection { |connection| mysql?(connection) }
      assert_equal mysql, place.nil? # auf PostgreSQL teilen sich beide die Sperre
    end
  end

  # Wer nicht angemeldet ist, teilt sich eine Nummer mit allen anderen Gästen: Für sie gibt es kein
  # „dieselbe Person“ und darum auch kein „arbeitet noch“.
  def test_anonymous_is_never_busy
    seen = nil
    guest = User.anonymous
    statements = statements_of { AttoWbs::ApplyLock.hold(@project, guest) { seen = busy?(@project, guest) } }
    assert_equal false, seen
    assert_empty statements
  end

  # Scheitert die Datenbank an der Frage selbst, gilt „arbeitet nicht“ (wie früher) – die Karte bekommt
  # ihren Stand statt eines Fehlers; der Fehler steht im Protokoll.
  def test_a_database_error_while_asking_means_not_busy
    logged = warnings
    lock_class.any_instance.stubs(:held?).raises(ActiveRecord::StatementInvalid, 'permission denied')
    assert_equal false, busy?
    assert_equal 1, logged.count { |text| text.include?('attoWBS') && text.include?('permission denied') }
  end

  private

  def busy?(project = @project, user = @jsmith)
    AttoWbs::ApplyLock.held?(project, user)
  end

  # Nach dem Schließen einer Verbindung: Die Sperre endet mit ihrer Sitzung, und deren Ende bemerkt die
  # Datenbank einen Augenblick, nachdem die Verbindung geschlossen ist – darum wird hier kurz gewartet.
  # Hinge die Sperre an einer Verbindung im Vorrat, bliebe sie.
  #
  # Nachgemessen am 23.12.2026: je 1.000-mal Sperre nehmen, Verbindung schließen, von einer anderen aus sofort
  # nachsehen (PostgreSQL 17.9 und MariaDB 11.8 auf vier Kernen, „Last“ sind acht Endlosschleifen darauf).
  #                      noch gehalten   frei nach dem Schließen: Mitte / 99 % / höchstens
  #   PostgreSQL, Ruhe        22              1,8 / 28,2 / 28,2 ms
  #   PostgreSQL, Last       123              5,0 / 18,1 / 20,8 ms
  #   MariaDB, Ruhe           36              0,6 /  5,3 /  5,3 ms
  #   MariaDB, Last           47              2,0 / 17,9 / 17,9 ms
  # In allen 228 Fällen nannte die Datenbank als Halter genau die geschlossene Sitzung, und immer wurde die Sperre
  # von selbst frei. Ohne das Warten scheiterte test_a_lock_that_cannot_be_released_ends_with_its_connection unter
  # Last in 45 (PostgreSQL) und 58 (MariaDB) von 150 Läufen, in Ruhe in 8 und 1; mit ihm in keinem von 600.
  def assert_lock_gone
    assert eventually { !busy? }, 'Die Sperre ist noch da: Ihre Verbindung ist nicht geschlossen worden'
  end

  # Die Art der Sperre auf dieser Datenbank.
  def lock_class
    ActiveRecord::Base.with_connection { |connection| AttoWbs::ApplyLock.lock_for(connection, @project, @jsmith).class }
  end

  # Sammelt, was ab jetzt als Warnung ins Protokoll geht.
  def warnings
    logged = []
    Rails.logger.stubs(:warn).with { |text| logged << text }
    logged
  end

  # Startet einen apply dieser Person in diesem Projekt auf einer eigenen Verbindung und kommt zurück,
  # sobald er läuft: [Thread, Queue zum Beenden, was der Block inside geliefert hat]. Was am Ende des Tests
  # noch läuft, beendet teardown.
  def start_apply(project = @project, user = @jsmith, &inside)
    ready = Queue.new
    finish = Queue.new
    thread = Thread.new do
      AttoWbs::ApplyLock.hold(project, user) do
        ready << (inside ? inside.call : :running)
        finish.pop(timeout: HOLD)
        nil
      end
    rescue StandardError => e
      ready << e
      raise
    end
    thread.report_on_exception = false
    state = ready.pop(timeout: WAIT)
    raise state if state.is_a?(Exception)
    raise 'Der apply kam nicht in Gang' if state.nil?

    @running << [thread, finish]
    [thread, finish, state]
  end

  # Die Nummer, unter der die Datenbank die Sitzung dieser Verbindung führt.
  def session_of(connection)
    connection.select_value(mysql?(connection) ? 'SELECT CONNECTION_ID()' : 'SELECT pg_backend_pid()')
  end

  # Beendet die Sitzung von außen, wie es das Ende ihres Prozesses täte.
  def kill_session(session)
    ActiveRecord::Base.with_connection do |connection|
      connection.execute(mysql?(connection) ? "KILL #{Integer(session)}" : "SELECT pg_terminate_backend(#{Integer(session)})")
    end
  end

  # Wie viele andere Sitzungen dieser Datenbank gerade eine Transaktion offen haben, ohne etwas zu tun.
  def open_transactions
    ActiveRecord::Base.with_connection do |connection|
      connection.uncached { connection.select_value(mysql?(connection) ? <<~MYSQL : <<~PG) }.to_i
        SELECT COUNT(*) FROM information_schema.innodb_trx JOIN information_schema.processlist ON id = trx_mysql_thread_id
        WHERE db = DATABASE() AND id <> CONNECTION_ID()
      MYSQL
        SELECT COUNT(*) FROM pg_stat_activity
        WHERE datname = current_database() AND state LIKE 'idle in transaction%' AND pid <> pg_backend_pid()
      PG
    end
  end

  def mysql?(connection)
    connection.adapter_name.match?(/mysql|trilogy/i)
  end

  def eventually(seconds = 5)
    deadline = Process.clock_gettime(Process::CLOCK_MONOTONIC) + seconds
    until (hit = yield) || Process.clock_gettime(Process::CLOCK_MONOTONIC) > deadline
      sleep 0.05
    end
    hit
  end

  def statements_of(&)
    statements = []
    listener = lambda do |_name, _start, _finish, _id, payload|
      statements << payload[:sql] unless %w[SCHEMA TRANSACTION].include?(payload[:name])
    end
    ActiveSupport::Notifications.subscribed(listener, 'sql.active_record', &)
    statements
  end
end
