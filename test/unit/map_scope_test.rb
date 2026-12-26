# frozen_string_literal: true

require File.expand_path('../test_helper', __dir__)

# Fixtures wie in tree_builder_test.rb: Projekt 1 mit Unterprojekten 3, 4,
# 5 (privat) und darunter 6. dlopper (3) ist nur in 1 Mitglied.
class AttoWbsMapScopeTest < ActiveSupport::TestCase
  def setup
    [1, 3, 4, 5, 6].each { |id| Project.find(id).enable_module!(:issue_tracking) }
    @project = Project.find(1)
  end

  def scope(user)
    AttoWbs::MapScope.new(@project, user)
  end

  def test_projects_start_with_root
    projects = scope(User.find(1)).projects
    assert_equal 1, projects.first.id
    assert_equal [1, 3, 4, 5, 6], projects.map(&:id).sort
    assert_equal projects.map(&:id), scope(User.find(1)).project_ids
  end

  def test_invisible_subproject_is_excluded
    assert_equal [1, 3, 4, 6], scope(User.find(3)).project_ids.sort
  end

  def test_project_returns_project_inside_map
    assert_equal Project.find(3), scope(User.find(1)).project(3)
    assert_equal Project.find(3), scope(User.find(1)).project('3')
  end

  def test_project_returns_nil_outside_map
    assert_nil scope(User.find(1)).project(2)
    assert_nil scope(User.find(3)).project(5)
    assert_nil scope(User.find(1)).project(nil)
    assert_nil scope(User.find(1)).project('ecookbook')
  end

  def test_issues_are_limited_to_visible_issues_of_map_projects
    ids = scope(User.find(3)).issues.pluck(:id)
    assert_includes ids, 1
    assert_includes ids, 5
    assert_not_includes ids, 4   # Projekt 2 liegt außerhalb der Karte
    assert_not_includes ids, 6   # Projekt 5 ist für dlopper unsichtbar
    assert_not_includes ids, 14  # privates Ticket eines anderen
  end
end
