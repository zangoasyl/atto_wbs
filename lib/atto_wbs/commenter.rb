# frozen_string_literal: true

module AttoWbs
  # Legt einen Kommentar an einem Ticket der Karte an – sofort und für sich,
  # nicht mit den gesammelten Änderungen. Geprüft wird Redmines eigenes Recht
  # (notes_addable?), gerufen werden dieselben Hooks wie beim Speichern des
  # Ticket-Formulars, und Redmine benachrichtigt wie gewohnt.
  #
  # Scheitert etwas, wenn der Kommentar schon festgeschrieben ist – die Benachrichtigung, der Hook eines anderen
  # Plugins –, steht das im Protokoll, und die Antwort bleibt :ok: Ein Fehler hieße für die Person „noch einmal
  # senden“, und der Kommentar stünde doppelt da (siehe Commit).
  class Commenter
    def initialize(scope, user, controller: nil)
      @scope = scope
      @user = user
      @controller = controller
    end

    # Liefert [:ok, Ticket, Journal, Stand davor] oder [:invalid | :forbidden | :gone, Meldung].
    # Stand davor: updated_on unmittelbar vor dem Kommentar – weicht er von dem ab, den die Karte
    # geladen hat, hat jemand das Ticket inzwischen geändert.
    def call(id, notes)
      return [:invalid, message(:comment_empty)] if notes.blank?
      return [:gone, message(:issue_gone)] unless Issue.exists?(id: id)

      issue = @scope.issues.find_by(id: id)
      return [:forbidden, message(:comment_not_allowed)] unless issue&.notes_addable?(@user)

      previous_user = User.current
      User.current = @user
      save(issue, notes)
    ensure
      User.current = previous_user if previous_user
    end

    private

    def save(issue, notes)
      previous = issue.updated_on
      journal = issue.init_journal(@user, notes)
      context = { params: hook_params(issue, notes), issue: issue, time_entry: nil, journal: journal, project: issue.project }
      hook(:controller_issues_edit_before_save, context)
      saved = Commit.run { issue.save or raise ActiveRecord::Rollback }
      return [:invalid, issue.errors.full_messages.join(' ').presence || message(:comment_empty)] unless saved

      after_save(context)
      [:ok, issue, journal, previous]
    end

    def after_save(context)
      hook(:controller_issues_edit_after_save, context)
    rescue StandardError => e
      Commit.log(e, 'Kommentar gespeichert; danach gescheitert')
    end

    def hook_params(issue, notes)
      ActionController::Parameters.new(project_id: issue.project&.identifier, id: issue.id, issue: { notes: notes })
    end

    def hook(name, context)
      @controller&.call_hook(name, context)
    end

    def message(name)
      I18n.t("atto_wbs.errors.#{name}")
    end
  end
end
