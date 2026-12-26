# frozen_string_literal: true

require File.expand_path('../test_helper', __dir__)

# Fixtures wie im TreeBuilder-Test: Projekt 1 mit Unterprojekten 3, 4, 5 (privat), 6.
class AttoWbsQueryFilterTest < ActiveSupport::TestCase
  def setup
    [1, 3, 4, 5, 6].each { |id| Project.find(id).enable_module!(:issue_tracking) }
    @project = Project.find(1)
    @admin = User.find(1)
    @jsmith = User.find(2)
    @dlopper = User.find(3)
    IssueQuery.delete_all
  end

  def teardown
    User.current = nil
  end

  def query(name, attrs = {})
    filters = attrs.delete(:filters) || { 'status_id' => { operator: 'o', values: [''] } }
    IssueQuery.create!({ name: name, project: @project, user: @admin,
                         visibility: IssueQuery::VISIBILITY_PUBLIC, filters: filters }.merge(attrs))
  end

  def filter(user = @admin)
    AttoWbs::QueryFilter.new(@project, user)
  end

  def map_ids(user = @admin)
    AttoWbs::MapScope.new(@project, user).issues
  end

  def test_ids_are_the_issues_of_the_map_that_match
    saved = query('Offene Fehler', filters: { 'status_id' => { operator: 'o', values: [''] },
                                              'tracker_id' => { operator: '=', values: ['1'] } })
    with_settings display_subprojects_issues: '1' do
      expected = map_ids.open.where(tracker_id: 1).pluck(:id).sort
      assert_operator expected.size, :>=, 2
      assert(expected.any? { |id| Issue.find(id).project_id != 1 }, 'Erwartet ein Ticket aus einem Unterprojekt')
      assert_equal expected, filter.ids(saved.id).sort
    end
  end

  def test_subprojects_follow_redmines_own_rule
    saved = query('Offen')
    with_settings display_subprojects_issues: '0' do
      assert_equal Issue.visible(@admin).open.where(project_id: 1).pluck(:id).sort, filter.ids(saved.id).sort
    end
  end

  def test_ids_never_leave_the_map_for_a_cross_project_query
    saved = query('Alles Offene', project: nil)
    ids = filter.ids(saved.id)
    assert_not_empty ids
    assert_empty ids - map_ids.pluck(:id)
    assert_operator Issue.open.where.not(project_id: [1, 3, 4, 5, 6]).count, :>, 0
  end

  def test_ids_only_contain_what_the_person_may_see
    saved = query('Alles', filters: { 'status_id' => { operator: '*', values: [''] } })
    with_settings display_subprojects_issues: '1' do
      visible = map_ids(@dlopper).pluck(:id).sort
      assert_equal visible, filter(@dlopper).ids(saved.id).sort
      assert_operator visible.size, :<, map_ids(@admin).count # dlopper sieht das private Unterprojekt nicht
    end
  end

  def test_me_means_the_person_asking_not_the_current_user
    saved = query('Meine', filters: { 'assigned_to_id' => { operator: '=', values: ['me'] } })
    Issue.generate!(project_id: 1, assigned_to_id: @dlopper.id, subject: 'Für dlopper')
    User.current = @admin
    with_settings display_subprojects_issues: '1' do
      ids = filter(@dlopper).ids(saved.id)
      assert_not_empty ids
      assert_equal [@dlopper.id], Issue.where(id: ids).distinct.pluck(:assigned_to_id)
    end
    assert_equal @admin, User.current
  end

  def test_private_query_of_someone_else_is_not_found
    saved = query('Privat', user: @dlopper, visibility: IssueQuery::VISIBILITY_PRIVATE)
    assert_raises(ActiveRecord::RecordNotFound) { filter(@jsmith).ids(saved.id) }
    assert_equal map_ids(@dlopper).open.where(project_id: 1).pluck(:id).sort,
                 with_settings(display_subprojects_issues: '0') { filter(@dlopper).ids(saved.id).sort }
  end

  def test_query_of_another_project_is_not_found
    saved = query('Fremd', project: Project.find(2))
    assert_raises(ActiveRecord::RecordNotFound) { filter.ids(saved.id) }
  end

  def test_unknown_or_malformed_id_is_not_found
    assert_raises(ActiveRecord::RecordNotFound) { filter.ids(999_999) }
    assert_raises(ActiveRecord::RecordNotFound) { filter.ids('abc') }
    assert_raises(ActiveRecord::RecordNotFound) { filter.ids(nil) }
    assert_raises(ActiveRecord::RecordNotFound) { filter.ids(%w[1 2]) }
  end

  def test_invalid_query_raises_invalid
    saved = query('Kaputt')
    saved.update_column(:filters, { 'start_date' => { operator: '=', values: ['kein Datum'] } })
    error = assert_raises(AttoWbs::QueryFilter::Invalid) { filter.ids(saved.id) }
    assert_not_empty error.message
  end

  # Ein Fehler der Datenbank steht im Log; der Text mit dem SQL geht nicht an den Browser.
  def test_database_error_is_not_passed_on
    saved = query('Kaputt')
    IssueQuery.any_instance.stubs(:base_scope)
              .raises(ActiveRecord::StatementInvalid.new('PG::SyntaxError: SELECT geheim FROM issues'))
    error = assert_raises(AttoWbs::QueryFilter::Invalid) { filter.ids(saved.id) }
    assert_equal I18n.t(:error_query_statement_invalid), error.message
    assert_no_match(/SELECT|geheim/, error.message)
  end

  def test_list_has_visible_queries_of_the_project_and_cross_project_ones_by_name
    query('Zebra')
    query('Alpha', project: nil)
    query('Fremd', project: Project.find(2))
    query('Privat', user: @dlopper, visibility: IssueQuery::VISIBILITY_PRIVATE)
    mine = query('Mitte', user: @jsmith, visibility: IssueQuery::VISIBILITY_PRIVATE)
    assert_equal %w[Alpha Mitte Zebra], filter(@jsmith).list.map { |entry| entry[:name] }
    assert_equal mine.id, filter(@jsmith).list[1][:id]
    assert_equal %w[Alpha Privat Zebra], filter(@dlopper).list.map { |entry| entry[:name] }
  end

  def test_list_is_json_serializable
    query('Eins')
    assert_equal [{ 'id' => IssueQuery.last.id, 'name' => 'Eins' }], JSON.parse(filter.list.to_json)
  end
end
