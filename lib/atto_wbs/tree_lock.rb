# frozen_string_literal: true

module AttoWbs
  # Hält alle Tickets eines Baums fest, während eines daraus gelöscht wird: Niemand sonst ändert eines oder hängt eines
  # hinein, und was die Prüfung sieht, gilt noch, wenn gelöscht wird. Gewartet wird auf den, der gerade dabei ist; danach
  # steht seine Änderung da.
  #
  # Das müssen die ersten Anweisungen der Transaktion an Tickets sein, und davor darf nichts ohne Sperre gelesen werden:
  # Unter REPEATABLE READ (Vorgabe von MySQL/MariaDB) legt die erste solche Abfrage fest, welchen Stand alle weiteren
  # sehen – hier den nach dem Warten. Gesperrt wird wie in Redmine selbst (IssueNestedSet#lock_nested_set) der ganze Baum
  # nach Nummern, unter MySQL/MariaDB hinter derselben Sperre für alle: In anderer Reihenfolge verklemmten sich die beiden.
  #
  # Ein Exemplar gilt für einen Stapel: Hat das Warten sich einmal nicht gelohnt, wartet der Rest nicht noch einmal so lange.
  class TreeLock
    # So viele Sekunden wird auf die Tickets gewartet. Länger hält sie nur, wer sehr viel auf einmal ändert – und die
    # Person sitzt davor. (Redmine selbst wartet unter MySQL/MariaDB 30 Sekunden, unter PostgreSQL ohne Ende.)
    WAIT = 10
    # So viele Sekunden auf die, die gerade eine Beziehung oder eine Zeitbuchung schreiben (siehe await_writers).
    WRITERS = 2
    # Nummer der Datenbank (MySQL), die Rails nur als StatementInvalid weitergibt.
    NOWAIT = 3572 # ER_LOCK_NOWAIT

    # Heißt dieser Fehler: Jemand anderes hält etwas so lange fest, dass nicht länger gewartet wurde? (Die Sperre für alle
    # bringt ein Gem mit, das Redmine nur unter MySQL/MariaDB lädt.)
    def self.gave_up?(error)
      error.is_a?(ActiveRecord::LockWaitTimeout) || error.class.name == 'WithAdvisoryLock::FailedToAcquireLock' ||
        (error.is_a?(ActiveRecord::StatementInvalid) && Retry.number_of(error) == NOWAIT)
    end

    # Von jetzt an wird nicht mehr gewartet: Wer die Tickets dann noch festhält, hält das Löschen auf.
    def impatient!
      @impatient = true
    end

    # → was der Block liefert; nil, wenn es das Ticket nicht mehr gibt
    def hold(id)
      with_patience do
        if Redmine::Database.mysql?
          Issue.with_advisory_lock!('lock_issues', timeout_seconds: @impatient ? 0 : WAIT) { yield if lock_from_root(id) }
        elsif lock_where_it_is(id)
          await_writers
          yield
        end
      end
    end

    private

    # Wie lange die Datenbank auf eine Zeile wartet. Unter PostgreSQL gilt das bis zum Ende dieser Transaktion.
    def with_patience
      return yield unless Redmine::Database.mysql? || Redmine::Database.postgresql?

      Issue.with_connection do |connection|
        if Redmine::Database.postgresql?
          connection.execute("SET LOCAL lock_timeout = '#{WAIT}s'")
          next yield
        end

        before = connection.uncached { connection.select_value('SELECT @@SESSION.innodb_lock_wait_timeout') }.to_i
        begin
          connection.execute("SET SESSION innodb_lock_wait_timeout = #{WAIT}")
          yield
        ensure
          connection.execute("SET SESSION innodb_lock_wait_timeout = #{before}") if connection.active?
        end
      end
    end

    def locking(scope)
      scope.lock(@impatient ? 'FOR UPDATE NOWAIT' : true)
    end

    def lock_from_root(id)
      root = locking(Issue.where(id: id)).pick(:root_id) or return false

      locking(Issue.where(root_id: root).reorder(:id)).ids.any?
    end

    # Ein Baum kann sich ändern, während auf ihn gewartet wird: Dann gehört das Ticket jetzt zu einem anderen.
    def lock_where_it_is(id)
      same_tree = "root_id IN (SELECT root_id FROM #{Issue.table_name} WHERE id = ?)"
      3.times do
        return true if locking(Issue.where(same_tree, id).reorder(:id)).ids.include?(id)
        return false unless Issue.uncached { Issue.exists?(id) }
      end
      raise ActiveRecord::StaleObjectError
    end

    # Eine Beziehung und eine Zeitbuchung fassen das Ticket nicht an, die Sperre hält sie also nicht auf – und solange sie
    # nicht festgeschrieben sind, sind sie nicht zu sehen. Unter MySQL/MariaDB wartet das gesperrte Lesen des Verlaufs auf sie.
    # PostgreSQL sagt nur, DASS jemand gerade in diese Tabellen schreibt: Das dauert Millisekunden, und so lange wird gewartet.
    # Wer länger braucht (ein Import), hält das Löschen nicht weiter auf.
    def await_writers
      return if @writers_take_long || !Redmine::Database.postgresql?

      deadline = clock + WRITERS
      sleep(0.02) while writing? && clock < deadline
      @writers_take_long = clock >= deadline
    end

    def writing?
      Issue.with_connection do |connection|
        tables = [IssueRelation, TimeEntry].map { |model| "#{connection.quote(model.table_name)}::regclass" }.join(', ')
        connection.uncached { connection.select_value(<<~SQL.squish) }.to_i.positive?
          SELECT COUNT(*) FROM pg_locks
          WHERE locktype = 'relation' AND mode = 'RowExclusiveLock' AND granted AND relation IN (#{tables})
            AND database = (SELECT oid FROM pg_database WHERE datname = current_database()) AND pid <> pg_backend_pid()
        SQL
      end
    end

    def clock
      Process.clock_gettime(Process::CLOCK_MONOTONIC)
    end
  end
end
