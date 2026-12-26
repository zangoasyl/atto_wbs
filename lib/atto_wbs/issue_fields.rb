# frozen_string_literal: true

module AttoWbs
  # Liest die Ticket-Felder, die attoWBS ändert, und bringt Werte aus dem
  # Browser in dieselbe Form. So lassen sich der Stand in Redmine, der Stand
  # beim Laden der Karte und der gewünschte Wert direkt vergleichen:
  # Integer oder nil, 'YYYY-MM-DD' oder nil, Float oder nil, Text mit \n.
  module IssueFields
    INTEGER = %w[tracker_id status_id priority_id assigned_to_id fixed_version_id done_ratio].freeze
    DATE = %w[start_date due_date].freeze
    TEXT = %w[subject description].freeze

    # Felder, die sich ohne Blick auf andere Tickets setzen lassen.
    SIMPLE = %w[subject description tracker_id status_id priority_id assigned_to_id
                fixed_version_id start_date due_date estimated_hours done_ratio].freeze

    # Benutzerdefinierte Felder heißen in Anfragen cf_<Nummer>.
    CUSTOM = /\Acf_(\d{1,9})\z/

    module_function

    def custom?(field)
      field.is_a?(String) && CUSTOM.match?(field)
    end

    def custom_id(field)
      field[CUSTOM, 1].to_i
    end

    # Wert eines benutzerdefinierten Feldes aus einer Anfrage: Text oder nil,
    # bei Mehrfachfeldern eine sortierte Liste von Texten. Redmine speichert
    # alle Formate als Text; ob der Wert zum Format passt, prüft Redmine beim
    # Speichern. Wirft ArgumentError bei unbrauchbarem Aufbau.
    def normalize_custom(value, multiple:)
      if multiple
        list = value.nil? ? [] : value
        raise ArgumentError, "keine Liste von Texten: #{value.inspect}" unless list.is_a?(Array) && list.all?(String)

        list.reject { |text| text == '' }.uniq.sort
      else
        raise ArgumentError, "kein Text: #{value.inspect}" unless value.nil? || value.is_a?(String)

        value.to_s == '' ? nil : value.gsub("\r\n", "\n")
      end
    end

    # Aktueller Wert eines benutzerdefinierten Feldes in der Form von
    # #normalize_custom. Hat das Ticket das Feld nicht, ist der Wert leer.
    def read_custom(issue, field)
      value = issue.custom_field_value(field)
      return Array(value).map(&:to_s).reject { |text| text == '' }.uniq.sort if field.multiple?

      text = value.is_a?(Array) ? value.first.to_s : value.to_s
      text == '' ? nil : text.gsub("\r\n", "\n")
    end

    # Aktueller Wert eines Feldes. Kennt zusätzlich parent_id und project_id.
    def read(issue, field)
      case field
      when 'parent_id', 'project_id', *INTEGER then issue.public_send(field)
      when *DATE then issue.public_send(field)&.to_s
      when 'estimated_hours' then issue.estimated_hours&.to_f
      when *TEXT then issue.public_send(field).to_s.gsub("\r\n", "\n")
      else raise ArgumentError, "unbekanntes Feld: #{field}"
      end
    end

    # Wert aus einer Anfrage in der Form von #read. Wirft ArgumentError bei
    # unbekanntem Feld oder unbrauchbarem Wert. parent_id gehört nicht
    # hierher: Der Wert kann auf ein neues Ticket desselben Stapels zeigen.
    def normalize(field, value)
      case field
      when 'project_id', *INTEGER then integer(value)
      when *DATE then date(value)
      when 'estimated_hours' then hours(value)
      when *TEXT then text(value)
      else raise ArgumentError, "unbekanntes Feld: #{field}"
      end
    end

    def integer(value)
      return nil if value.nil? || value == ''
      return value if value.is_a?(Integer) && value >= 0
      return value.to_i if value.is_a?(String) && value.match?(/\A\d+\z/)

      raise ArgumentError, "keine Nummer: #{value.inspect}"
    end

    def date(value)
      return nil if value.nil? || value == ''
      raise ArgumentError, "kein Datum: #{value.inspect}" unless value.is_a?(String) && value.match?(/\A\d{4}-\d{2}-\d{2}\z/)

      Date.iso8601(value).to_s
    end

    def hours(value)
      return nil if value.nil? || value == ''
      return value.to_f if value.is_a?(Numeric) && value >= 0
      return value.to_f if value.is_a?(String) && value.match?(/\A\d+(\.\d+)?\z/)

      raise ArgumentError, "keine Stundenzahl: #{value.inspect}"
    end

    def text(value)
      return '' if value.nil?
      raise ArgumentError, "kein Text: #{value.inspect}" unless value.is_a?(String)

      value.gsub("\r\n", "\n")
    end
  end
end
