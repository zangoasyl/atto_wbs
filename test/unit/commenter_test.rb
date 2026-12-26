# frozen_string_literal: true

require File.expand_path('../test_helper', __dir__)

# Fixtures wie im ChangeApplier-Test: jsmith (2) ist Manager in Projekt 1,
# Ticket 4 liegt in Projekt 2 (außerhalb der Karte).
class AttoWbsCommenterTest < ActiveSupport::TestCase
  include AttoWbsTestHelper

  class Recorder
    attr_reader :calls

    def initialize
      @calls = []
    end

    def call_hook(name, context = {})
      @calls << [name, context]
    end
  end

  def setup
    [1, 3, 4, 5, 6].each { |id| Project.find(id).enable_module!(:issue_tracking) }
    @project = Project.find(1)
    @jsmith = User.find(2)
    User.current = nil
  end

  def teardown
    User.current = nil
  end

  def comment(id, notes, user: @jsmith, controller: nil)
    scope = AttoWbs::MapScope.new(@project, user)
    AttoWbs::Commenter.new(scope, user, controller: controller).call(id, notes)
  end

  def test_adds_the_note_as_this_person
    status, issue, journal = comment(1, 'Sieht gut aus')
    assert_equal :ok, status
    assert_equal 1, issue.id
    assert_equal [1, @jsmith.id, 'Sieht gut aus', false],
                 [journal.journalized_id, journal.user_id, journal.notes, journal.private_notes]
    assert journal.persisted?
    assert_equal Issue.find(1).updated_on.to_i, issue.updated_on.to_i
  end

  # Die Karte erkennt daran, ob jemand das Ticket seit dem Laden geändert hat.
  def test_returns_the_stamp_from_before_the_note
    Issue.where(id: 1).update_all(updated_on: Time.utc(2026, 12, 1, 8, 0, 0))
    status, issue, _, previous = comment(1, 'Sieht gut aus')
    assert_equal :ok, status
    assert_equal Time.utc(2026, 12, 1, 8, 0, 0), previous
    assert_operator issue.updated_on, :>, previous
  end

  # Was nach dem Festschreiben scheitert – Redmines Benachrichtigung, der Hook eines anderen Plugins –, ändert nichts
  # daran, dass der Kommentar dasteht. Ein Fehler hieße für die Person: noch einmal senden, und er stünde doppelt da.
  def test_an_error_after_the_commit_does_not_hide_that_the_note_is_there
    logged = errors_logged
    [RuntimeError.new('Warteschlange nicht erreichbar'), ActiveRecord::StaleObjectError.new].each_with_index do |error, n|
      status, issue, journal = after_commit_fails(Journal, :send_notification, error) { comment(1, "Trotzdem #{n}") }
      assert_equal [:ok, 1, "Trotzdem #{n}", 1], [status, issue.id, journal.reload.notes, Journal.where(notes: "Trotzdem #{n}").count]
    end
    broken = Recorder.new
    broken.define_singleton_method(:call_hook) { |name, _ = {}| raise 'Hook kaputt' if name == :controller_issues_edit_after_save }
    assert_equal :ok, comment(1, 'Trotz Hook', controller: broken).first
    assert_equal 1, Journal.where(notes: 'Trotz Hook').count
    assert_equal 3, logged.size, logged.inspect
  end

  # Weiß niemand, ob das Festschreiben gilt, ist das kein „nicht gespeichert“.
  def test_an_uncertain_commit_is_an_error
    errors_logged
    assert_raises(AttoWbs::Commit::Uncertain) do
      commit_fails(ActiveRecord::ConnectionFailed.new('server closed the connection')) { comment(1, 'Ungewiss') }
    end
  end

  def test_keeps_the_text_as_written
    _, _, journal = comment(1, "  eingerückt\n\nzweite Zeile\n")
    assert_equal "  eingerückt\n\nzweite Zeile\n", journal.reload.notes
  end

  def test_blank_note_is_invalid
    ['', " \n\t"].each do |notes|
      assert_no_difference 'Journal.count' do
        status, message = comment(1, notes)
        assert_equal :invalid, status
        assert message.present?
      end
    end
  end

  def test_needs_the_right_to_add_notes
    Role.find(1).remove_permission!(:add_issue_notes)
    assert_no_difference 'Journal.count' do
      status, message = comment(1, 'x')
      assert_equal :forbidden, status
      assert message.present?
    end
  end

  def test_issue_outside_the_map_is_forbidden
    assert_no_difference 'Journal.count' do
      assert_equal :forbidden, comment(4, 'x').first
    end
  end

  def test_missing_issue_is_gone
    assert_equal :gone, comment(999_999, 'x').first
  end

  def test_calls_the_hooks_of_redmines_issue_form
    recorder = Recorder.new
    comment(1, 'Mit Hook', controller: recorder)
    assert_equal %i[controller_issues_edit_before_save controller_issues_edit_after_save], recorder.calls.map(&:first)
    context = recorder.calls.first.last
    assert_equal ['Mit Hook', 1, 'Mit Hook'], [context[:journal].notes, context[:issue].id, context[:params][:issue][:notes]]
    assert context.key?(:time_entry)
  end

  def test_restores_the_current_user
    User.current = User.find(1)
    comment(1, 'x')
    assert_equal User.find(1), User.current
  end
end
