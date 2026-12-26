# frozen_string_literal: true

require File.expand_path('../delete_test_helper', __dir__)

# Löschen, während jemand anderes im selben Augenblick speichert: Zwischen der Prüfung und dem Löschen ändert niemand mehr
# etwas, und was gerade noch unterwegs war, wird abgewartet und gesehen (TreeLock). Sonst löschte
# Redmine mit, was die Person nie sah – und auf MariaDB hieße es „Unerwarteter Fehler“.
#
# Der andere hat seine eigene Verbindung (AttoWbsSecondConnection): Er hat geändert, aber noch nicht festgeschrieben, wenn
# das Löschen beginnt.
class AttoWbsChangeApplierLockTest < ActiveSupport::TestCase
  include AttoWbsTestHelper
  include AttoWbsSecondConnection
  include AttoWbsDeleteTestHelper
  include AttoWbsDeleteOrders

  self.use_transactional_tests = false

  def setup
    super
    @parent = generate
    @child = generate(parent_issue_id: @parent.id)
    change_as(@dlopper, @child, notes: 'Eine Notiz')
    @seen = card
  end

  # Löscht, während der andere (dlopper) mitten in change steckt. → das Ergebnis des Löschens
  def delete_during(change, issue = @parent)
    order = delete(issue, @seen)
    while_another_connection_changes(-> { as(@dlopper, &change) }) { apply(order).first }
  end

  def assert_nothing_lost(*issues)
    assert_equal issues.map(&:id).sort, Issue.where(id: issues.map(&:id)).ids.sort
  end

  test 'Ein Kommentar am Ticket, der gerade gespeichert wird, ist ein Konflikt' do
    result = delete_during(-> { change_as(@dlopper, @parent, notes: 'Bitte nicht löschen') })
    assert_equal %w[conflict changed], outcome(result), result.inspect
    assert_nothing_lost(@parent, @child)
  end

  test 'Eine Änderung an einer Unteraufgabe, die gerade gespeichert wird, ist ein Konflikt, der sie nennt' do
    result = delete_during(-> { change_as(@dlopper, @child, subject: 'Fremd') })
    assert_equal ['conflict', 'descendant_changed', [@child.id]], [*outcome(result), result[:changed]], result.inspect
    assert_equal 'Fremd', Issue.find(@child.id).subject
  end

  test 'Eine neue Unteraufgabe, die gerade entsteht, wird nicht mitgelöscht' do
    late = nil
    result = delete_during(-> { late = generate(parent_issue_id: @child.id, author: @dlopper) })
    # Den Vermerk am Oberticket schreibt Redmine erst nach dem Festschreiben: Je nachdem steht er schon da.
    assert_includes [%w[conflict changed], %w[conflict descendants], %w[conflict descendant_changed]], outcome(result), result.inspect
    assert_nothing_lost(@parent, @child, late)
  end

  test 'Eine Notiz, die gerade bearbeitet wird, ist ein Konflikt – sie fasst das Ticket nicht an' do
    note = Journal.where(journalized_type: 'Issue', journalized_id: @child.id).where.not(notes: ['', nil]).last
    result = delete_during(-> { note.update!(notes: 'Doch wichtig', updated_by: @dlopper) })
    assert_equal ['conflict', 'descendant_changed', [@child.id]], [*outcome(result), result[:changed]], result.inspect
    assert_equal 'Doch wichtig', note.reload.notes
  end

  test 'Hängt jemand das Ticket gerade in einen anderen Baum, wird auch dort nichts übersehen' do
    other = generate
    @seen = card
    result = delete_during(-> { change_as(@dlopper, @parent, parent_issue_id: other.id) })
    assert_equal %w[conflict changed], outcome(result), result.inspect
    assert_equal other.id, Issue.find(@parent.id).parent_id
    assert_nothing_lost(@parent, @child, other)
  end

  test 'Löscht jemand das Ticket gerade selbst, ist es danach nicht mehr da' do
    result = delete_during(-> { Issue.find(@parent.id).destroy })
    assert_equal 'gone', result[:status], result.inspect
  end

  test 'Rechnet jemand gerade eine Unteraufgabe hoch und stehen sich beide im Weg, bleibt es nicht bei einem Fehler' do
    # Der andere hat die Unteraufgabe gesperrt und will gleich ans Oberticket; das Löschen sperrt in der Reihenfolge der Nummern.
    order = delete(@parent, @seen)
    ready = Queue.new
    other = Thread.new do
      ActiveRecord::Base.connection_pool.with_connection do
        Issue.transaction do
          Issue.where(id: @child.id).update_all(updated_on: Time.now)
          ready << true
          sleep 0.3
          Issue.where(id: @parent.id).update_all(updated_on: Time.now)
        end
      end
    rescue ActiveRecord::StatementInvalid
      nil # die Datenbank hat ihn als Opfer gewählt
    end
    ready.pop
    result = apply(order).first
    other.join
    assert_not_equal 'rejected', result[:status], result.inspect
  end

  test 'Ist jemand anderes jedes Mal schneller, ist das ein Konflikt am Ticket – beim Löschen mit seinem Grund' do
    late = ->(*) { raise ActiveRecord::StaleObjectError }
    replacing(AttoWbs::TreeLock, :hold, late) { assert_equal %w[conflict changed], outcome(apply(delete(@parent, @seen)).first) }
    assert_nothing_lost(@parent, @child)
  end

  # --- Eine Beziehung oder eine Buchung fasst das Ticket nicht an, keine Sperre hält sie auf ---

  test 'Eine Beziehung, die gerade entsteht, wird abgewartet und ist ein Konflikt' do
    other = generate
    @seen = card
    result = delete_during(-> { relate_as(@dlopper, @parent, other) })
    assert_equal %w[conflict changed], outcome(result), result.inspect
    assert_equal 1, IssueRelation.where(issue_from_id: @parent.id).count
    assert_nothing_lost(@parent, @child)
  end

  test 'Eine Buchung, die gerade entsteht, wird abgewartet: Das Löschen wird abgelehnt' do
    result = delete_during(-> { TimeEntry.generate!(issue: Issue.find(@child.id), user: @dlopper, author: @dlopper, hours: 3, project: Project.find(1)) })
    assert_equal ['rejected', [I18n.t('atto_wbs.errors.has_time_entries')]], result.values_at(:status, :errors), result.inspect
    assert_nothing_lost(@parent, @child)
  end

  # --- Wer die Tickets lange festhält, hält das Löschen auf – mit einem wahren Satz, und nur einmal ---

  test 'Hält jemand die Tickets lange fest, sagt die Antwort das, und der Rest des Stapels wartet nicht noch einmal' do
    free = generate
    second = generate(parent_issue_id: @parent.id)
    @seen = card
    order = [@child, second, free].map { |issue| delete(issue, @seen) }
    held = replacing_constant(AttoWbs::TreeLock, :WAIT, 1) do
      started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
      results = while_another_connection_holds("SELECT id FROM issues WHERE id = #{@parent.id} FOR UPDATE") { apply(order) }
      assert_operator Process.clock_gettime(Process::CLOCK_MONOTONIC) - started, :<, 2.5
      results
    end
    busy = I18n.t('atto_wbs.errors.busy')
    assert_equal [['rejected', [busy]], ['rejected', [busy]], ['deleted', nil]], (held.map { |result| result.values_at(:status, :errors) })
    assert_nothing_lost(@parent, @child, second)
    # Danach gilt wieder, was die Datenbank vorgibt.
    limit = Redmine::Database.mysql? ? 'SELECT @@SESSION.innodb_lock_wait_timeout' : 'SHOW lock_timeout'
    assert_includes [50, '50', '0'], Issue.connection.select_value(limit)
    assert_equal 'deleted', apply(order.first).first[:status]
  end

  if Redmine::Database.mysql?
    test 'Hält jemand Redmines Sperre für alle Tickets lange fest, sagt die Antwort auch das' do
      ready = Queue.new
      done = Queue.new
      other = Thread.new do
        ActiveRecord::Base.connection_pool.with_connection { Issue.with_advisory_lock!('lock_issues') { (ready << true) && done.pop(timeout: 20) } }
      end
      ready.pop
      result = replacing_constant(AttoWbs::TreeLock, :WAIT, 1) { apply(delete(@parent, @seen)).first }
      done << true
      other.join
      assert_equal ['rejected', [I18n.t('atto_wbs.errors.busy')]], result.values_at(:status, :errors)
    end
  end

  def replacing_constant(owner, name, value)
    was = owner.const_get(name)
    silence_warnings { owner.const_set(name, value) }
    yield
  ensure
    silence_warnings { owner.const_set(name, was) }
  end

  def book(issue)
    on_another_connection { TimeEntry.generate!(issue: Issue.find(issue.id), user: @dlopper, author: @dlopper, hours: 3, project: Project.find(1)) }
  end

  test 'Bucht jemand Zeit zwischen Prüfung und Löschen, wird das Löschen zurückgenommen, und die Buchung bleibt' do
    order = delete(@parent, @seen)
    [->(original) { book(@child) || original.call }, ->(original) { original.call.tap { book(@child) } }].each do |during|
      top = @parent.id
      result = nil
      replacing(Issue, :destroy, ->(original) { original.receiver.id == top ? during.call(original) : original.call }) { result = apply(order).first }
      assert_equal ['rejected', [I18n.t('atto_wbs.errors.has_time_entries')]], result.values_at(:status, :errors), result.inspect
      assert_nothing_lost(@parent, @child)
      assert_equal [3.0], TimeEntry.where(issue_id: @child.id).pluck(:hours)
      TimeEntry.where(issue_id: @child.id).delete_all
    end
    assert_equal 'deleted', apply(order).first[:status]
  end
end
