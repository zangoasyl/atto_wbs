# frozen_string_literal: true

# Lädt Redmines Testumgebung (Fixtures, Hilfen).
require File.expand_path('../../../test/test_helper', __dir__)

# Hilfen für die Tests des Plugins.
module AttoWbsTestHelper
  # Lässt die ersten `times` Anläufe eines Speicherns scheitern, als hätte die Datenbank sie
  # zurückgenommen, und liefert, wie oft das Speichern angesetzt hat. Gewartet wird dabei nicht.
  #
  # Ein Anlauf ist ein Durchlauf des Blocks, den AttoWbs::Retry wiederholt – genau das wird gezählt.
  # Transaktionen, die sonst jemand auf denselben Modellen öffnet (das Aufräumen in AttoWbs::Orphans
  # nach dem Speichern), sind keine Anläufe und scheitern nicht mit. Ein gescheiterter Anlauf scheitert
  # gleich zu Beginn, wie an seiner ersten Anweisung: Er hat noch nichts geschrieben. Dass ein Anlauf,
  # der mittendrin scheitert, nichts hinterlässt, prüfen eigene Tests (…fails_midway…, layout_save_test.rb).
  def failing_attempts(times, error = ActiveRecord::Deadlocked)
    AttoWbs::Retry.stubs(:wait)
    attempts = 0
    run = AttoWbs::Retry.method(:run)
    AttoWbs::Retry.define_singleton_method(:run) do |&block|
      run.call do
        attempts += 1
        raise error, 'Deadlock found when trying to get lock' if attempts <= times

        block.call
      end
    end
    yield
    attempts
  ensure
    # run steht in Retry selbst: Die Ersatzmethode hat sie überschrieben und wird wieder durch sie ersetzt.
    AttoWbs::Retry.define_singleton_method(:run, run) if run
  end

  # Tut so, als gäbe es die Tabelle der Speichervorgänge seit dieser Zeit (siehe AttoWbsSave::MARKER). Wer die
  # Tabelle leert, nimmt auch diese Angabe weg; ohne sie sagt settle nie „nichts davon ist gespeichert“.
  def saves_noted_since(time)
    AttoWbsSave.where(AttoWbsSave::MARKER).delete_all
    AttoWbsSave.create!(**AttoWbsSave::MARKER, user_id: 0, state: 'marker', begun_at: time.to_i)
  end

  # Lässt für die Dauer des Blocks eine Nacharbeit scheitern, die Redmine erst nach dem Festschreiben tut (step: eine
  # Methode von Issue oder Journal, siehe deren after_commit).
  def after_commit_fails(model, step, error = RuntimeError.new('Warteschlange nicht erreichbar'), &)
    called = 0
    fail_now = lambda do |*|
      called += 1
      raise error
    end
    result = replacing(model, step, fail_now, &)
    assert_operator called, :>, 0, "#{step} wurde gar nicht gerufen"
    result
  end

  # Lässt für die Dauer des Blocks das erste Festschreiben (oder Freigeben eines Sicherungspunkts: In einem Test, der
  # selbst in einer Transaktion läuft, ist das dasselbe) mit diesem Fehler scheitern.
  def commit_fails(error, &)
    pending = true
    kind = ActiveRecord::ConnectionAdapters
    refuse = lambda do |commit|
      next commit.call unless pending

      pending = false
      raise error
    end
    replacing(kind::RealTransaction, :commit, refuse) { replacing(kind::SavepointTransaction, :commit, refuse, &) }
  end

  # Sammelt, was ab jetzt als Fehler ins Protokoll geht.
  def errors_logged
    logged = []
    Rails.logger.stubs(:error).with { |text| logged << text.to_s }
    logged
  end

  # Ersetzt für die Dauer des Blocks eine Methode der Klasse und liefert, was der Block liefert.
  # replacement bekommt die ursprüngliche Methode, an ihr Objekt gebunden, und danach die Argumente des
  # Aufrufs. Eine private Methode bleibt privat; eine geerbte ist danach wieder nur geerbt.
  def replacing(klass, name, replacement)
    original = klass.instance_method(name)
    hidden = klass.private_method_defined?(name)
    own = original.owner == klass
    klass.define_method(name) { |*args, &block| replacement.call(original.bind(self), *args, &block) }
    klass.send(:private, name) if hidden
    yield
  ensure
    if original && own
      klass.define_method(name, original)
      klass.send(:private, name) if hidden
    elsif original
      klass.send(:remove_method, name)
    end
  end
end

# Hilfen für Tests mit einer zweiten, echten Verbindung zur Datenbank: Sie hält in einer offenen
# Transaktion eine Sperre oder ändert etwas, während die erste arbeitet. Solche Tests laufen nicht in
# einer Transaktion (use_transactional_tests = false): Was sie anlegen, muss für beide Verbindungen
# festgeschrieben sein. Die Tabellen des Plugins räumen sie selbst wieder leer; Redmines eigene Tabellen
# lädt Rails nach einem solchen Test von selbst neu.
module AttoWbsSecondConnection
  # So viele Sekunden hält die zweite Verbindung ihre Sperre höchstens. Ein Speichern, das auf sie
  # wartet, kommt erst danach zurück – ohne diese Grenze wartete es auf PostgreSQL ohne Ende und auf
  # MySQL/MariaDB bis innodb_lock_wait_timeout (Vorgabe 50 s).
  HOLD = 5
  # So viele Sekunden wartet ein Test höchstens darauf, dass die zweite Verbindung so weit ist.
  WAIT = 20

  private

  # Die Anweisung, mit der eine andere Verbindung genau diese Zeile sperrt.
  def row(record)
    "SELECT id FROM #{record.class.quoted_table_name} WHERE id = #{record.id} FOR UPDATE"
  end

  # Führt den Block aus, während eine zweite Verbindung die Anweisungen in einer offenen Transaktion
  # ausgeführt hat und deren Sperren hält, und liefert, was der Block liefert. Danach nimmt die zweite
  # Verbindung alles zurück. Kommt der Block erst zurück, nachdem sie ihre Sperren nach HOLD Sekunden
  # von selbst losgelassen hat, hat er auf sie gewartet: Das ist der Fehler, um den es hier geht.
  def while_another_connection_holds(*statements)
    ready = Queue.new
    release = Queue.new
    gave_up = false
    holder = Thread.new do
      ActiveRecord::Base.connection_pool.with_connection do |connection|
        connection.transaction do
          statements.each { |sql| connection.execute(sql) }
          ready << :held
          gave_up = release.pop(timeout: HOLD).nil?
          raise ActiveRecord::Rollback
        end
      end
    rescue StandardError => e
      ready << e
    end
    held = ready.pop(timeout: WAIT)
    raise held if held.is_a?(Exception)
    raise 'Die zweite Verbindung kam nicht an ihre Sperren' if held.nil?

    started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    value = yield
    waited = (Process.clock_gettime(Process::CLOCK_MONOTONIC) - started).round(1)
    assert_not gave_up, "Kam erst nach #{waited} s zurück: gewartet, bis die zweite Verbindung " \
                        "ihre Sperre nach #{HOLD} s von selbst losließ"
    value
  ensure
    release << :go
    holder&.join
  end

  # Führt den Block aus, während eine zweite Verbindung in einer offenen Transaktion change ausgeführt hat
  # und kurz danach festschreibt: Der Block liest also noch den alten Stand und trifft beim Schreiben auf
  # die Sperre und dann auf die Änderung des anderen. Liefert, was der Block liefert.
  def while_another_connection_changes(change, pause: 0.4)
    ready = Queue.new
    changer = Thread.new do
      ActiveRecord::Base.connection_pool.with_connection do
        ActiveRecord::Base.transaction do
          change.call
          ready << :changed
          sleep pause
        end
      end
    rescue StandardError => e
      ready << e
    end
    changed = ready.pop(timeout: WAIT)
    raise changed if changed.is_a?(Exception)
    raise 'Die zweite Verbindung kam nicht zu ihrer Änderung' if changed.nil?

    yield
  ensure
    changer&.join
  end

  # Führt den Block auf einer zweiten Verbindung aus (festgeschrieben) und wartet, bis er fertig ist.
  def on_another_connection(&block)
    failure = nil
    Thread.new do
      ActiveRecord::Base.connection_pool.with_connection(&block)
    rescue StandardError => e
      failure = e
    end.join(WAIT) or raise 'Die zweite Verbindung wurde nicht fertig'
    raise failure if failure
  end

  # MariaDB meldet „Record has changed since last read“ nur unter REPEATABLE READ mit
  # innodb_snapshot_isolation. Damit die Tests dazu nicht davon abhängen, wie die Testdatenbank gerade
  # eingestellt ist, stellt die eigene Verbindung für die Dauer des Blocks genau das ein. Andere
  # Datenbanken bleiben, wie sie sind.
  def with_strict_snapshots(&)
    with_repeatable_read(snapshots: true, &)
  end

  # Stellt die eigene Verbindung für die Dauer des Blocks auf REPEATABLE READ – die Vorgabe von
  # MySQL/MariaDB, unter der eine Transaktion bei ihrer ersten Abfrage ohne Sperre festlegt, welchen Stand
  # sie sieht – mit oder ohne innodb_snapshot_isolation (ohne: wie MySQL und ältere MariaDB). So hängen
  # die Tests dazu nicht davon ab, wie die Testdatenbank gerade eingestellt ist (auch nicht im Lauf mit
  # READ COMMITTED). Andere Datenbanken bleiben, wie sie sind.
  def with_repeatable_read(snapshots:)
    connection = ActiveRecord::Base.lease_connection
    return yield unless connection.adapter_name.match?(/mysql|trilogy/i)

    read = ->(name) { connection.select_value("SELECT @@SESSION.#{name}") rescue nil } # rubocop:disable Style/RescueModifier
    level = read.call('transaction_isolation') || read.call('tx_isolation')
    before = read.call('innodb_snapshot_isolation')
    begin
      connection.execute('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ')
      connection.execute("SET SESSION innodb_snapshot_isolation = #{snapshots ? 1 : 0}") unless before.nil?
      yield
    ensure
      connection.execute("SET SESSION TRANSACTION ISOLATION LEVEL #{level.tr('-', ' ')}") if level
      connection.execute("SET SESSION innodb_snapshot_isolation = #{before.to_i}") unless before.nil?
    end
  end
end
