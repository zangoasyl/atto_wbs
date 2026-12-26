# frozen_string_literal: true

require File.expand_path('../test_helper', __dir__)

class AttoWbsIssueFieldsTest < ActiveSupport::TestCase
  F = AttoWbs::IssueFields

  def test_simple_fields
    assert_equal %w[subject description tracker_id status_id priority_id assigned_to_id
                    fixed_version_id start_date due_date estimated_hours done_ratio], F::SIMPLE
  end

  def test_read_returns_normalized_values
    issue = Issue.find(1)
    issue.start_date = Date.new(2026, 3, 1)
    issue.due_date = nil
    issue.estimated_hours = 2
    issue.description = "a\r\nb"
    assert_equal '2026-03-01', F.read(issue, 'start_date')
    assert_nil F.read(issue, 'due_date')
    assert_equal 2.0, F.read(issue, 'estimated_hours')
    assert_kind_of Float, F.read(issue, 'estimated_hours')
    assert_equal "a\nb", F.read(issue, 'description')
    assert_equal 'Cannot print recipes', F.read(issue, 'subject')
    assert_equal 1, F.read(issue, 'status_id')
    assert_nil F.read(issue, 'assigned_to_id')
    assert_nil F.read(issue, 'parent_id')
    assert_equal 1, F.read(issue, 'project_id')
  end

  def test_read_empty_description_is_empty_string
    issue = Issue.find(1)
    issue.description = nil
    assert_equal '', F.read(issue, 'description')
  end

  def test_read_unknown_field_raises
    assert_raises(ArgumentError) { F.read(Issue.find(1), 'is_private') }
  end

  def test_normalize_integer_fields
    assert_equal 5, F.normalize('status_id', '5')
    assert_equal 5, F.normalize('status_id', 5)
    assert_nil F.normalize('assigned_to_id', '')
    assert_nil F.normalize('assigned_to_id', nil)
    assert_equal 40, F.normalize('done_ratio', 40)
    assert_equal 3, F.normalize('project_id', '3')
    assert_raises(ArgumentError) { F.normalize('status_id', 'abc') }
    assert_raises(ArgumentError) { F.normalize('status_id', 5.5) }
    assert_raises(ArgumentError) { F.normalize('status_id', -1) }
    assert_raises(ArgumentError) { F.normalize('status_id', [1]) }
  end

  def test_normalize_date_fields
    assert_equal '2026-03-01', F.normalize('start_date', '2026-03-01')
    assert_nil F.normalize('due_date', '')
    assert_nil F.normalize('due_date', nil)
    assert_raises(ArgumentError) { F.normalize('due_date', '2026-02-30') }
    assert_raises(ArgumentError) { F.normalize('due_date', '01.03.2026') }
    assert_raises(ArgumentError) { F.normalize('due_date', 20_260_301) }
  end

  def test_normalize_hours
    assert_equal 2.0, F.normalize('estimated_hours', 2)
    assert_equal 2.5, F.normalize('estimated_hours', '2.5')
    assert_equal 2.5, F.normalize('estimated_hours', 2.5)
    assert_nil F.normalize('estimated_hours', '')
    assert_nil F.normalize('estimated_hours', nil)
    assert_raises(ArgumentError) { F.normalize('estimated_hours', '2,5') }
    assert_raises(ArgumentError) { F.normalize('estimated_hours', -1) }
  end

  def test_normalize_text_fields
    assert_equal '', F.normalize('subject', nil)
    assert_equal ' a ', F.normalize('subject', ' a ')
    assert_equal "a\nb", F.normalize('description', "a\r\nb")
    assert_equal '', F.normalize('description', nil)
    assert_raises(ArgumentError) { F.normalize('subject', 5) }
  end

  def test_normalize_unknown_field_raises
    assert_raises(ArgumentError) { F.normalize('is_private', true) }
    assert_raises(ArgumentError) { F.normalize('parent_id', 5) } # löst der ChangeApplier selbst auf
  end

  # --- Benutzerdefinierte Felder ---

  def test_custom_names
    assert F.custom?('cf_12')
    assert_equal 12, F.custom_id('cf_12')
    ['cf_', 'cf_x', 'cf_1 ', 'xcf_1', 'cf_-1', "cf_1\n", :cf_1, nil, 12].each do |name|
      assert_not F.custom?(name), name.inspect
    end
  end

  def test_normalize_custom_single_value
    assert_nil F.normalize_custom(nil, multiple: false)
    assert_nil F.normalize_custom('', multiple: false)
    assert_equal ' ', F.normalize_custom(' ', multiple: false)
    assert_equal "a\nb", F.normalize_custom("a\r\nb", multiple: false)
    [5, true, %w[a], { 'a' => 1 }].each do |value|
      assert_raises(ArgumentError, value.inspect) { F.normalize_custom(value, multiple: false) }
    end
  end

  def test_normalize_custom_list
    assert_equal [], F.normalize_custom(nil, multiple: true)
    assert_equal [], F.normalize_custom([''], multiple: true)
    assert_equal %w[a b], F.normalize_custom(%w[b a b], multiple: true)
    ['a', 5, [1], [nil], { 'a' => 1 }].each do |value|
      assert_raises(ArgumentError, value.inspect) { F.normalize_custom(value, multiple: true) }
    end
  end

  def test_read_custom_in_the_same_form
    issue = Issue.find(1)
    text = IssueCustomField.find(2)
    assert_equal '125', F.read_custom(issue, text)
    issue.custom_field_values = { '2' => '' }
    assert_nil F.read_custom(issue, text)
    list = IssueCustomField.find(1)
    list.update!(multiple: true)
    issue = Issue.find(1)
    issue.custom_field_values = { '1' => %w[Oracle MySQL] }
    assert_equal %w[MySQL Oracle], F.read_custom(issue, list)
    issue.custom_field_values = { '1' => [''] }
    assert_equal [], F.read_custom(issue, list)
    assert_nil F.read_custom(Issue.generate!(project_id: 1, tracker_id: 2), IssueCustomField.find(2).tap { |f| f.multiple = false })
  end
end
