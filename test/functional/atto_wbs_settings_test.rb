# frozen_string_literal: true

require File.expand_path('../test_helper', __dir__)

class AttoWbsSettingsTest < Redmine::ControllerTest
  tests SettingsController

  def test_plugin_settings_show_load_limit
    @request.session[:user_id] = 1
    get :plugin, params: { id: 'atto_wbs' }
    assert_response :success
    assert_select 'input[name=?][value=?]', 'settings[max_issues]', '2000'
  end

  def test_plugin_settings_show_the_warning_rules_switched_on_by_default
    @request.session[:user_id] = 1
    get :plugin, params: { id: 'atto_wbs' }
    assert_response :success
    AttoWbs::WarningRules::RULES.each do |rule|
      assert_select 'input[type=hidden][name=?][value=?]', "settings[warn_#{rule}]", '0'
      assert_select 'input[type=checkbox][name=?][value=?][checked=checked]', "settings[warn_#{rule}]", '1'
    end
    assert_select 'input[name=?][value=?]', 'settings[stale_days]', '30'
  end

  def test_plugin_settings_show_what_was_saved
    @request.session[:user_id] = 1
    with_settings plugin_atto_wbs: { 'max_issues' => '500', 'warn_stale' => '0', 'stale_days' => '14' } do
      get :plugin, params: { id: 'atto_wbs' }
      assert_select 'input[type=checkbox][name=?]:not([checked])', 'settings[warn_stale]'
      assert_select 'input[type=checkbox][name=?][checked=checked]', 'settings[warn_overdue]'
      assert_select 'input[name=?][value=?]', 'settings[stale_days]', '14'
      assert_select 'input[name=?][value=?]', 'settings[max_issues]', '500'
    end
  end

  def test_plugin_settings_can_be_saved
    @request.session[:user_id] = 1
    post :plugin, params: { id: 'atto_wbs', settings: { max_issues: '2000', warn_overdue: '1', warn_stale: '0', stale_days: '10' } }
    assert_redirected_to '/settings/plugin/atto_wbs'
    rules = AttoWbs::WarningRules.current
    assert_equal false, rules[:rules][:stale]
    assert_equal true, rules[:rules][:overdue]
    assert_equal 10, rules[:stale_days]
  end
end
