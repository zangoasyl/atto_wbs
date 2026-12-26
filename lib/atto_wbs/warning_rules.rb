# frozen_string_literal: true

module AttoWbs
  # Welche Warnhinweise die Karte zeigt und ab wann ein Ticket als „lange
  # unverändert“ gilt – aus den Plugin-Einstellungen, mit Vorgaben für alles,
  # was dort (noch) nicht steht.
  module WarningRules
    RULES = %w[overdue unassigned unestimated blocked stale].freeze
    DEFAULT_STALE_DAYS = 30
    MAX_STALE_DAYS = 3650

    # Vorgaben für die Plugin-Einstellungen (init.rb).
    SETTING_DEFAULTS = RULES.to_h { |rule| ["warn_#{rule}", '1'] }
                            .merge('stale_days' => DEFAULT_STALE_DAYS.to_s).freeze

    module_function

    # → { rules: { overdue: true, … }, stale_days: 30 }
    def current(settings = Setting.plugin_atto_wbs)
      settings = {} unless settings.respond_to?(:[])
      { rules: RULES.to_h { |rule| [rule.to_sym, settings["warn_#{rule}"].to_s != '0'] },
        stale_days: stale_days(settings['stale_days']) }
    end

    # Ganze Tage von 1 bis MAX_STALE_DAYS; alles andere ist die Vorgabe.
    def stale_days(value)
      text = value.to_s.strip
      return DEFAULT_STALE_DAYS unless text.match?(/\A\d{1,4}\z/)

      days = text.to_i
      days.between?(1, MAX_STALE_DAYS) ? days : DEFAULT_STALE_DAYS
    end
  end
end
