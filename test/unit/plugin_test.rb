# frozen_string_literal: true

require File.expand_path('../test_helper', __dir__)

class AttoWbsPluginTest < ActiveSupport::TestCase
  def test_plugin_is_registered
    plugin = Redmine::Plugin.find(:atto_wbs)
    assert_equal 'attoWBS', plugin.name
    assert_equal AttoWbs::VERSION, plugin.version
    assert_equal '1.1.4', plugin.version
  end

  # Redmines Plugin-Liste zeigt die Beschreibung in der Sprache der Person.
  def test_description_follows_the_language
    plugin = Redmine::Plugin.find(:atto_wbs)
    I18n.with_locale(:de) do
      assert_equal 'Mindmap der Ticket-Hierarchie: anlegen, umhängen, anordnen, auswerten.', plugin.description
    end
    I18n.with_locale(:en) do
      assert_equal 'Mind map of the issue hierarchy: create, re-parent, arrange, evaluate.', plugin.description
    end
    # Eine Sprache, die das Plugin nicht kennt, bekommt den englischen Text.
    I18n.with_locale(:fr) { assert_match(/\AMind map of the issue hierarchy/, plugin.description) }
  end

  # Das Ansehen-Recht ist ein Lese-Recht und gilt damit auch in geschlossenen
  # Projekten. Es darf nur Aktionen freigeben, die es gibt.
  def test_view_permission_covers_only_existing_actions
    permission = Redmine::AccessControl.permission(:view_atto_wbs)
    assert permission.read?
    permission.actions.each do |action|
      controller, name = action.split('/')
      assert_equal 'atto_wbs', controller
      assert AttoWbsController.action_methods.include?(name), "Aktion #{action} gibt es nicht"
    end
  end

  def test_layout_permission_is_not_a_read_permission
    permission = Redmine::AccessControl.permission(:edit_atto_wbs_layout)
    assert_not permission.read?
    assert permission.require_loggedin?
  end
end
