# frozen_string_literal: true

require File.expand_path('../test_helper', __dir__)

class AttoWbsWarningRulesTest < ActiveSupport::TestCase
  ALL_ON = { overdue: true, unassigned: true, unestimated: true, blocked: true, stale: true }.freeze

  def current(settings)
    with_settings plugin_atto_wbs: settings do
      return AttoWbs::WarningRules.current
    end
  end

  def test_defaults_without_saved_settings
    assert_equal({ rules: ALL_ON, stale_days: 30 }, current({}))
  end

  def test_defaults_when_only_the_load_limit_was_saved
    assert_equal({ rules: ALL_ON, stale_days: 30 }, current('max_issues' => '500'))
  end

  def test_a_rule_can_be_switched_off
    result = current('warn_stale' => '0', 'warn_blocked' => '1')
    assert_equal ALL_ON.merge(stale: false), result[:rules]
  end

  def test_all_rules_off
    off = AttoWbs::WarningRules::RULES.to_h { |rule| ["warn_#{rule}", '0'] }
    assert_equal ALL_ON.transform_values { false }, current(off)[:rules]
  end

  def test_stale_days_from_settings
    assert_equal 14, current('stale_days' => '14')[:stale_days]
    assert_equal 1, current('stale_days' => '1')[:stale_days]
    assert_equal 3650, current('stale_days' => '3650')[:stale_days]
  end

  def test_unusable_stale_days_fall_back_to_the_default
    ['abc', '', '0', '-3', '3651', '1.5', nil].each do |value|
      assert_equal 30, current('stale_days' => value)[:stale_days], value.inspect
    end
  end

  def test_setting_keys_and_defaults_cover_every_rule
    assert_equal %w[overdue unassigned unestimated blocked stale], AttoWbs::WarningRules::RULES
    defaults = AttoWbs::WarningRules::SETTING_DEFAULTS
    assert_equal '30', defaults['stale_days']
    AttoWbs::WarningRules::RULES.each { |rule| assert_equal '1', defaults["warn_#{rule}"] }
  end
end
