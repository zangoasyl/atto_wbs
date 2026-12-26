require File.expand_path('../test_helper', __dir__)

# Die Sprachdateien, gelesen mit dem Parser, den auch Redmine benutzt: Jeder Schlüssel und jeder Wert ist Text.
# Ohne Anführungszeichen liest YAML manches anders, als es dasteht – „Yes“ und „No“ als Wahrheitswerte,
# „14:03“ als Zahl, „2026-12-22“ als Datum –, und die Oberfläche zeigte dann den Schlüssel statt des Textes.
class LocalesTest < ActiveSupport::TestCase
  LOCALES = %w[de en].freeze

  def texts(language)
    path = File.expand_path("../../config/locales/#{language}.yml", __dir__)
    YAML.safe_load_file(path, permitted_classes: [Date, Time, Symbol], aliases: true)
  end

  def flat(node, prefix = '', into = {})
    node.each do |key, value|
      name = "#{prefix}#{key.inspect}"
      into[name] = [key, value]
      flat(value, "#{name}.", into) if value.is_a?(Hash)
    end
    into
  end

  test 'every key and every value of both locale files is text' do
    LOCALES.each do |language|
      wrong = flat(texts(language)).reject { |_, (key, value)| key.is_a?(String) && (value.is_a?(String) || value.is_a?(Hash)) }
      assert_empty wrong.transform_values { |(key, value)| [key.class, value.class] }, "#{language}.yml: nicht als Text gelesen"
    end
  end

  test 'both locale files name the same keys' do
    german, english = LOCALES.map { |language| flat(texts(language)[language]).reject { |_, (_, value)| value.is_a?(Hash) }.keys.sort }
    assert_equal [], (german - english) + (english - german)
  end
end
