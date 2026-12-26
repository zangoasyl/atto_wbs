# frozen_string_literal: true

module AttoWbs
  # Gespeicherte Redmine-Abfragen als Filter der Karte: welche es für die
  # Person gibt und welche Tickets der Karte eine davon erfüllt.
  class QueryFilter
    # Die Abfrage lässt sich nicht auswerten (z. B. ein Filter mit
    # unbrauchbarem Wert).
    class Invalid < StandardError; end

    def initialize(project, user = User.current)
      @project = project
      @user = user
      @scope = MapScope.new(project, user)
    end

    # Die für die Person sichtbaren Abfragen des geöffneten Projekts und die
    # projektübergreifenden, nach Name.
    def list
      queries.order(:name, :id).pluck(:id, :name).map { |id, name| { id: id, name: name } }
    end

    # Nummern der Tickets der Karte, die die Abfrage erfüllt. Die Abfrage gilt
    # so, wie Redmine sie im geöffneten Projekt auswertet (Unterprojekte nach
    # Redmines Einstellung oder dem Filter der Abfrage), beschränkt auf das,
    # was in der Karte liegt und die Person sehen darf.
    def ids(query_id)
      query = find(query_id)
      query.project = @project
      raise Invalid, query.errors.full_messages.join(', ').presence || 'invalid query' unless query.valid?

      as_user do
        query.base_scope.where(Issue.table_name => { project_id: @scope.project_ids })
             .pluck("#{Issue.table_name}.id")
      end
    rescue ActiveRecord::StatementInvalid, Query::StatementInvalid => e
      # Wie Redmine: Der Text der Datenbank (mit dem SQL) gehört ins Log, nicht in die Antwort.
      Rails.logger.error("attoWBS: Abfrage #{query_id.inspect} ließ sich nicht auswerten: #{e.message}")
      raise Invalid, I18n.t(:error_query_statement_invalid)
    end

    private

    def queries
      IssueQuery.visible(@user).where(project_id: [nil, @project.id])
    end

    def find(query_id)
      raise ActiveRecord::RecordNotFound unless query_id.is_a?(Integer) || query_id.to_s.match?(/\A\d{1,18}\z/)

      queries.find(query_id.to_i)
    end

    # Redmines Abfragen lesen „ich“ und die Sichtbarkeit aus User.current.
    def as_user
      previous = User.current
      User.current = @user
      yield
    ensure
      User.current = previous
    end
  end
end
