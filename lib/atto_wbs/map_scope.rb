# frozen_string_literal: true

module AttoWbs
  # Der Bereich einer Karte: das geöffnete Projekt und seine Nachfahren, in
  # denen die Person Tickets sehen darf. Alles, was attoWBS liest oder ändert,
  # liegt in diesem Bereich.
  class MapScope
    attr_reader :root, :user

    def initialize(root, user = User.current)
      @root = root
      @user = user
    end

    # Das geöffnete Projekt zuerst, dann die sichtbaren Nachfahren in
    # Baumreihenfolge.
    def projects
      @projects ||= [@root] + @root.descendants
                                   .where(Project.allowed_to_condition(@user, :view_issues))
                                   .order(:lft).to_a
    end

    def project_ids
      projects.map(&:id)
    end

    # Das Projekt mit dieser Nummer, wenn es zur Karte gehört, sonst nil.
    def project(id)
      return nil unless id.is_a?(Integer) || id.to_s.match?(/\A\d+\z/)

      by_id[id.to_i]
    end

    # Die für die Person sichtbaren Tickets der Karte.
    def issues
      Issue.visible(@user).where(project_id: project_ids)
    end

    private

    def by_id
      @by_id ||= projects.index_by(&:id)
    end
  end
end
