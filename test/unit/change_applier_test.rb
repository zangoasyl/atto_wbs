# frozen_string_literal: true

require File.expand_path('../test_helper', __dir__)

# Fixtures: Projekt 1 (öffentlich) mit Unterprojekten 3, 4 (öffentlich) und
# 5 (privat). jsmith (2) ist Manager in 1 und 5, in 3 und 4 Nichtmitglied.
# dlopper (3) ist Entwickler in 1. Ticket 1 hat gebuchte Zeit, Ticket 2 ist
# dlopper zugewiesen, Ticket 4 liegt in Projekt 2 (außerhalb der Karte),
# Ticket 14 ist privat (Projekt 3).
class AttoWbsChangeApplierTest < ActiveSupport::TestCase
  include AttoWbsTestHelper

  def setup
    [1, 3, 4, 5, 6].each { |id| Project.find(id).enable_module!(:issue_tracking) }
    @project = Project.find(1)
    @jsmith = User.find(2)
    @dlopper = User.find(3)
    User.current = nil
    ActionMailer::Base.deliveries.clear
  end

  def teardown
    User.current = nil
  end

  # Wendet Änderungen so an, wie sie nach dem Einlesen von JSON ankommen.
  def apply(*changes, user: @jsmith, controller: nil)
    AttoWbs::ChangeApplier.new(@project, user, controller: controller).call(JSON.parse(changes.flatten.to_json))
  end

  def create(key, attrs)
    { op: 'create', key: key, attrs: { project_id: 1, parent_id: nil, subject: 'Neu' }.merge(attrs) }
  end

  def update(id, base, attrs)
    { op: 'update', id: id, base: base, attrs: attrs }
  end

  # Ein Löschauftrag ohne Verlaufsmarke, wie ihn ein Bündel bis 1.1.1 schickt: Es gilt nur der gleiche Stempel
  # (mit Marke: siehe change_applier_delete_test.rb). stamps: die Stempel der Unteraufgaben, wie die Karte sie zeigt.
  def delete(id, descendants: [], updated_on: nil)
    { op: 'delete', id: id,
      base: { updated_on: updated_on || stamp(id), descendants: descendants, stamps: descendants.to_h { |below| [below, stamp(below)] } } }
  end

  def stamp(id)
    Issue.find(id).updated_on.utc.iso8601
  end

  def generate(attrs = {})
    Issue.generate!({ project_id: 1, tracker_id: 1 }.merge(attrs))
  end

  def statuses(results)
    results.map { |r| r[:status] }
  end

  # Ändert ein Ticket als andere Person, mit Eintrag in der Historie.
  def change_as(user, issue_id, attrs)
    issue = Issue.find(issue_id)
    issue.init_journal(user)
    issue.assign_attributes(attrs)
    issue.save!
  end

  # --- Anlegen ---

  def test_create_under_project
    result = apply(create('n1', subject: 'Konzept', tracker_id: 2)).first
    assert_equal 'created', result[:status]
    assert_equal 'n1', result[:key]
    issue = Issue.find(result[:id])
    assert_equal 'Konzept', issue.subject
    assert_equal 1, issue.project_id
    assert_equal 2, issue.tracker_id
    assert_equal @jsmith, issue.author
    assert_nil issue.parent_id
    assert_equal issue.tracker.default_status_id, issue.status_id
  end

  def test_create_under_existing_issue
    result = apply(create('n1', parent_id: 1)).first
    assert_equal 'created', result[:status]
    assert_equal 1, Issue.find(result[:id]).parent_id
    detail = Issue.find(1).journals.order(:id).last.details.first
    assert_equal 'child_id', detail.prop_key
    assert_equal result[:id].to_s, detail.value
  end

  def test_create_chain_of_new_issues
    results = apply(create('n1', subject: 'Oben'), create('n2', subject: 'Unten', parent_id: 'n1'))
    assert_equal %w[created created], statuses(results)
    assert_equal results[0][:id], Issue.find(results[1][:id]).parent_id
  end

  def test_create_child_listed_before_parent
    results = apply(create('n2', subject: 'Unten', parent_id: 'n1'), create('n1', subject: 'Oben'))
    assert_equal %w[created created], statuses(results)
    assert_equal %w[n2 n1], results.map { |r| r[:key] }
    assert_equal results[1][:id], Issue.find(results[0][:id]).parent_id
  end

  def test_create_without_tracker_uses_first_allowed_tracker
    result = apply(create('n1', {})).first
    assert_equal 'created', result[:status]
    assert_equal 1, Issue.find(result[:id]).tracker_id
  end

  def test_create_sets_start_date_like_redmine
    with_settings default_issue_start_date_to_creation_date: '1' do
      result = apply(create('n1', {})).first
      assert_equal @jsmith.today, Issue.find(result[:id]).start_date
    end
    with_settings default_issue_start_date_to_creation_date: '0' do
      result = apply(create('n2', {})).first
      assert_nil Issue.find(result[:id]).start_date
    end
  end

  def test_create_without_permission_is_rejected
    Role.find(2).remove_permission!(:add_issues)
    assert_no_difference 'Issue.count' do
      result = apply(create('n1', {}), user: @dlopper).first
      assert_equal 'rejected', result[:status]
      assert_equal 'n1', result[:key]
      assert result[:errors].first.present?
    end
  end

  def test_create_with_blank_subject_is_rejected
    assert_no_difference 'Issue.count' do
      result = apply(create('n1', subject: '')).first
      assert_equal 'rejected', result[:status]
      assert_includes result[:errors], 'Subject cannot be blank'
    end
  end

  def test_create_child_is_skipped_when_parent_fails
    assert_no_difference 'Issue.count' do
      results = apply(create('n1', subject: ''), create('n2', parent_id: 'n1'), create('n3', parent_id: 'n2'))
      assert_equal %w[rejected skipped skipped], statuses(results)
      assert_equal 'parent_failed', results[1][:reason]
    end
  end

  def test_create_under_unknown_new_key_is_rejected
    assert_no_difference 'Issue.count' do
      assert_equal %w[rejected], statuses(apply(create('n1', parent_id: 'n9')))
    end
  end

  def test_create_in_project_outside_map_is_rejected
    assert_no_difference 'Issue.count' do
      result = apply(create('n1', project_id: 2)).first
      assert_equal 'rejected', result[:status]
    end
  end

  def test_create_under_issue_outside_map_is_rejected
    assert_no_difference 'Issue.count' do
      assert_equal %w[rejected], statuses(apply(create('n1', parent_id: 4)))
    end
  end

  # Wechselt das Oberticket im selben Stapel das Projekt, ist es beim Anlegen
  # noch im alten. Die Unteraufgabe entsteht dort und wandert danach mit.
  def test_create_under_parent_uses_project_of_parent
    Role.non_member.add_permission!(:manage_subtasks)
    results = apply(create('n1', project_id: 3, parent_id: 2),
                    update(2, { parent_id: nil, project_id: 1 }, { parent_id: 5, project_id: 3 }))
    assert_equal %w[created updated], statuses(results)
    child = Issue.find(results[0][:id])
    assert_equal [3, 2], [child.project_id, child.parent_id]
    assert_equal 3, Issue.find(2).project_id
  end

  def test_create_under_parent_stays_in_its_project_when_parent_does_not_move
    results = apply(create('n1', project_id: 3, parent_id: 2),
                    update(2, { parent_id: 999, project_id: 1 }, { parent_id: 5, project_id: 3 }))
    assert_equal %w[created conflict], statuses(results)
    assert_equal 1, Issue.find(results[0][:id]).project_id
  end

  def test_create_with_disallowed_tracker_is_rejected
    role = Role.find(1)
    role.set_permission_trackers('add_issues', [2])
    role.save!
    assert_no_difference 'Issue.count' do
      result = apply(create('n1', tracker_id: 1)).first
      assert_equal 'rejected', result[:status]
      assert_match(/Tracker/, result[:errors].first)
    end
  end

  def test_create_under_issue_without_manage_subtasks_is_rejected
    Role.find(1).remove_permission!(:manage_subtasks)
    assert_no_difference 'Issue.count' do
      result = apply(create('n1', parent_id: 1)).first
      assert_equal 'rejected', result[:status]
      assert_match(/Parent task/, result[:errors].first)
    end
  end

  def test_create_with_unknown_field_is_rejected
    assert_no_difference 'Issue.count' do
      change = create('n1', {})
      change[:attrs][:is_private] = true
      assert_equal %w[rejected], statuses(apply(change))
    end
  end

  # --- Ändern ---

  def test_update_subject
    assert_difference 'Journal.count', 1 do
      result = apply(update(1, { subject: 'Cannot print recipes' }, { subject: 'Drucken geht nicht' })).first
      assert_equal 'updated', result[:status]
      assert_equal 'i1', result[:key]
    end
    assert_equal 'Drucken geht nicht', Issue.find(1).subject
    journal = Issue.find(1).journals.order(:id).last
    assert_equal @jsmith, journal.user
    detail = journal.details.first
    assert_equal %w[subject Cannot\ print\ recipes Drucken\ geht\ nicht], [detail.prop_key, detail.old_value, detail.value]
  end

  def test_update_two_fields_one_journal
    assert_difference 'Journal.count', 1 do
      result = apply(update(1, { subject: 'Cannot print recipes', priority_id: 4 }, { subject: 'X', priority_id: 6 })).first
      assert_equal 'updated', result[:status]
    end
    issue = Issue.find(1)
    assert_equal ['X', 6], [issue.subject, issue.priority_id]
  end

  def test_update_dates_and_hours
    result = apply(update(2, { start_date: stored(2, :start_date), due_date: nil, estimated_hours: 0.5 },
                          { start_date: '2026-03-02', due_date: '2026-03-09', estimated_hours: 4.5 })).first
    assert_equal 'updated', result[:status]
    issue = Issue.find(2)
    assert_equal [Date.new(2026, 3, 2), Date.new(2026, 3, 9), 4.5], [issue.start_date, issue.due_date, issue.estimated_hours]

    result = apply(update(2, { due_date: '2026-03-09' }, { due_date: nil })).first
    assert_equal 'updated', result[:status]
    assert_nil Issue.find(2).due_date
  end

  def stored(id, field)
    Issue.find(id).public_send(field)&.to_s
  end

  def test_update_reparent
    result = apply(update(2, { parent_id: nil }, { parent_id: 1 })).first
    assert_equal 'updated', result[:status]
    child = Issue.find(2)
    parent = Issue.find(1)
    assert_equal 1, child.parent_id
    assert_equal 1, child.root_id
    assert_operator parent.lft, :<, child.lft
    assert_operator child.rgt, :<, parent.rgt
  end

  def test_update_to_top_level
    child = generate(parent_issue_id: 1)
    result = apply(update(child.id, { parent_id: 1 }, { parent_id: nil })).first
    assert_equal 'updated', result[:status]
    assert_nil child.reload.parent_id
  end

  def test_update_parent_to_new_issue
    results = apply(update(2, { parent_id: nil }, { parent_id: 'n1' }), create('n1', {}))
    assert_equal %w[updated created], statuses(results)
    assert_equal results[1][:id], Issue.find(2).parent_id
  end

  def test_update_is_skipped_when_new_parent_failed
    results = apply(create('n1', subject: ''), update(2, { parent_id: nil, subject: stored(2, :subject) },
                                                      { parent_id: 'n1', subject: 'X' }))
    assert_equal %w[rejected skipped], statuses(results)
    assert_equal 'parent_failed', results[1][:reason]
    assert_not_equal 'X', Issue.find(2).subject
  end

  def test_update_unchanged_when_values_already_set
    assert_no_difference 'Journal.count' do
      result = apply(update(1, { subject: 'Alter Stand' }, { subject: 'Cannot print recipes' })).first
      assert_equal 'unchanged', result[:status]
    end
  end

  def test_update_conflict_when_field_changed_by_other
    change_as(@dlopper, 1, subject: 'Von Dave')
    assert_no_difference 'Journal.count' do
      result = apply(update(1, { subject: 'Cannot print recipes' }, { subject: 'Meins' })).first
      assert_equal 'conflict', result[:status]
      field = result[:fields]['subject']
      assert_equal 'Meins', field[:mine]
      assert_equal 'Von Dave', field[:theirs]
      assert_equal 'Dave Lopper', field[:by]
      assert_equal Issue.find(1).journals.order(:id).last.created_on.utc.iso8601, field[:at]
    end
    assert_equal 'Von Dave', Issue.find(1).subject
  end

  def test_update_conflict_without_history_has_no_author
    Issue.where(id: 1).update_all(subject: 'Still geändert')
    field = apply(update(1, { subject: 'Cannot print recipes' }, { subject: 'Meins' })).first[:fields]['subject']
    assert_equal 'Still geändert', field[:theirs]
    assert_nil field[:by]
    assert_nil field[:at]
  end

  def test_update_no_conflict_when_other_field_changed
    change_as(@dlopper, 1, priority_id: 6)
    result = apply(update(1, { subject: 'Cannot print recipes' }, { subject: 'Meins' })).first
    assert_equal 'updated', result[:status]
    issue = Issue.find(1)
    assert_equal ['Meins', 6], [issue.subject, issue.priority_id]
  end

  def test_update_conflict_holds_back_all_fields_of_issue
    change_as(@dlopper, 1, subject: 'Von Dave')
    result = apply(update(1, { subject: 'Cannot print recipes', priority_id: 4 }, { subject: 'Meins', priority_id: 6 })).first
    assert_equal 'conflict', result[:status]
    assert_equal ['subject'], result[:fields].keys
    assert_equal 4, Issue.find(1).priority_id
  end

  def test_update_same_value_as_other_is_no_conflict
    change_as(@dlopper, 1, subject: 'Gleich')
    result = apply(update(1, { subject: 'Cannot print recipes' }, { subject: 'Gleich' })).first
    assert_equal 'unchanged', result[:status]
  end

  def test_update_parent_conflict
    change_as(@dlopper, 2, parent_issue_id: 3)
    result = apply(update(2, { parent_id: nil }, { parent_id: 1 })).first
    assert_equal 'conflict', result[:status]
    assert_equal({ mine: 1, theirs: 3 }, result[:fields]['parent_id'].slice(:mine, :theirs))
    assert_equal 'Dave Lopper', result[:fields]['parent_id'][:by]
    assert_equal 3, Issue.find(2).parent_id
  end

  def test_update_without_edit_permission_is_rejected
    Role.find(2).remove_permission!(:edit_issues)
    result = apply(update(1, { subject: 'Cannot print recipes' }, { subject: 'X' }), user: @dlopper).first
    assert_equal 'rejected', result[:status]
    assert_equal 'Cannot print recipes', Issue.find(1).subject
  end

  def test_update_own_issue_with_edit_own_permission
    role = Role.find(2)
    role.remove_permission!(:edit_issues)
    role.add_permission!(:edit_own_issues)
    own = generate(author_id: 3, subject: 'Eigenes')
    result = apply(update(own.id, { subject: 'Eigenes' }, { subject: 'Eigenes, neu' }), user: @dlopper).first
    assert_equal 'updated', result[:status]
    assert_equal 'Eigenes, neu', own.reload.subject
  end

  def test_update_parent_without_manage_subtasks_is_rejected
    Role.find(1).remove_permission!(:manage_subtasks)
    result = apply(update(2, { parent_id: nil, subject: stored(2, :subject) }, { parent_id: 1, subject: 'X' })).first
    assert_equal 'rejected', result[:status]
    assert_match(/Parent task/, result[:errors].first)
    issue = Issue.find(2)
    assert_nil issue.parent_id
    assert_not_equal 'X', issue.subject
  end

  def test_update_status_not_allowed_by_workflow_is_rejected
    WorkflowTransition.where(tracker_id: 1, old_status_id: 1, new_status_id: 3).delete_all
    result = apply(update(1, { status_id: 1 }, { status_id: 3 })).first
    assert_equal 'rejected', result[:status]
    assert_match(/Status/, result[:errors].first)
    assert_equal 1, Issue.find(1).status_id
  end

  def test_update_invisible_issue_is_gone
    result = apply(update(14, { subject: 'egal' }, { subject: 'X' }), user: @dlopper).first
    assert_equal 'gone', result[:status]
    assert_equal 'i14', result[:key]
    assert_not_equal 'X', Issue.find(14).subject
  end

  def test_update_issue_outside_map_is_gone
    result = apply(update(4, { subject: 'Issue on project 2' }, { subject: 'X' })).first
    assert_equal 'gone', result[:status]
    assert_equal 'Issue on project 2', Issue.find(4).subject
  end

  def test_update_parent_outside_map_is_rejected
    result = apply(update(1, { parent_id: nil }, { parent_id: 4 })).first
    assert_equal 'rejected', result[:status]
    assert_nil Issue.find(1).parent_id
  end

  def test_update_circular_parent_is_rejected
    child = generate(parent_issue_id: 1)
    result = apply(update(1, { parent_id: nil }, { parent_id: child.id })).first
    assert_equal 'rejected', result[:status]
    assert result[:errors].first.present?
    assert_nil Issue.find(1).parent_id
  end

  def test_swap_parent_and_child
    top = generate(subject: 'A')
    below = generate(subject: 'B', parent_issue_id: top.id)
    results = apply(update(below.id, { parent_id: top.id }, { parent_id: nil }),
                    update(top.id, { parent_id: nil }, { parent_id: below.id }))
    assert_equal %w[updated updated], statuses(results)
    assert_nil below.reload.parent_id
    assert_equal below.id, top.reload.parent_id
  end

  def test_update_unknown_field_is_rejected
    result = apply(update(1, { is_private: false }, { is_private: true })).first
    assert_equal 'rejected', result[:status]
    assert_equal false, Issue.find(1).is_private
  end

  def test_update_without_base_value_is_rejected
    result = apply(update(1, {}, { subject: 'X' })).first
    assert_equal 'rejected', result[:status]
    assert_equal 'Cannot print recipes', Issue.find(1).subject
  end

  def test_update_with_malformed_value_is_rejected
    result = apply(update(1, { due_date: nil }, { due_date: '31.12.2026' })).first
    assert_equal 'rejected', result[:status]
  end

  def test_update_stale_object_becomes_conflict
    Issue.any_instance.stubs(:save).raises(ActiveRecord::StaleObjectError)
    result = apply(update(1, { subject: 'Cannot print recipes' }, { subject: 'X' })).first
    assert_equal 'conflict', result[:status]
    assert_nil result[:fields]
  end

  # --- Projektwechsel ---

  def test_move_to_subproject_takes_same_project_children_along
    Role.non_member.add_permission!(:manage_subtasks)
    parent = generate(subject: 'Wandert')
    child = generate(subject: 'Kind', parent_issue_id: parent.id)
    results = apply(update(parent.id, { parent_id: nil, project_id: 1 }, { parent_id: 5, project_id: 3 }),
                    update(child.id, { project_id: 1 }, { project_id: 3 }))
    assert_equal %w[updated unchanged], statuses(results)
    assert_equal [3, 5], [parent.reload.project_id, parent.parent_id]
    assert_equal [3, parent.id], [child.reload.project_id, child.parent_id]
  end

  # Wandert ein Oberticket ins Unterprojekt, nimmt Redmine jede Unteraufgabe
  # mit, die in dem Augenblick noch darunter hängt. Deshalb kommt die
  # Unteraufgabe, die hier bleiben soll, zuerst.
  def test_child_leaves_before_its_parent_changes_project
    parent = generate(subject: 'Paket')
    child = generate(subject: 'Kind', parent_issue_id: parent.id)
    anchor = generate(subject: 'Anker')
    results = apply(update(child.id, { parent_id: parent.id, project_id: 1 }, { parent_id: anchor.id, project_id: 1 }),
                    update(parent.id, { parent_id: nil, project_id: 1 }, { parent_id: nil, project_id: 3 }))
    assert_equal %w[updated updated], statuses(results)
    assert_equal [1, anchor.id], [child.reload.project_id, child.parent_id]
    assert_equal 3, parent.reload.project_id
  end

  # In der falschen Reihenfolge hat Redmine die Unteraufgabe schon
  # mitgenommen. Das wird als Konflikt gemeldet, nicht still hingenommen.
  def test_child_leaving_too_late_is_a_conflict
    parent = generate(subject: 'Paket')
    child = generate(subject: 'Kind', parent_issue_id: parent.id)
    anchor = generate(subject: 'Anker')
    results = apply(update(parent.id, { parent_id: nil, project_id: 1 }, { parent_id: nil, project_id: 3 }),
                    update(child.id, { parent_id: parent.id, project_id: 1 }, { parent_id: anchor.id, project_id: 1 }))
    assert_equal %w[updated conflict], statuses(results)
    assert_equal ['project_id'], results[1][:fields].keys
    assert_equal [3, parent.id], [child.reload.project_id, child.parent_id]
  end

  # Ohne Angabe des Projekts darf ein Ticket nicht unter ein Oberticket
  # eines anderen Projekts geraten.
  def test_reparent_without_project_into_other_project_is_rejected
    parent = generate(subject: 'Paket')
    child = generate(subject: 'Kind', parent_issue_id: parent.id)
    anchor = generate(subject: 'Anker')
    results = apply(update(parent.id, { parent_id: nil, project_id: 1 }, { parent_id: nil, project_id: 3 }),
                    update(child.id, { parent_id: parent.id }, { parent_id: anchor.id }))
    assert_equal %w[updated rejected], statuses(results)
    assert_equal [I18n.t('atto_wbs.errors.project_mismatch')], results[1][:errors]
    assert_equal [3, parent.id], [child.reload.project_id, child.parent_id]
  end

  def test_reparent_without_project_inside_the_same_project
    child = generate(subject: 'Kind')
    anchor = generate(subject: 'Anker')
    result = apply(update(child.id, { parent_id: nil }, { parent_id: anchor.id })).first
    assert_equal 'updated', result[:status]
    assert_equal anchor.id, child.reload.parent_id
  end

  # Redmine verlangt das Recht „Unteraufgaben verwalten“ im Zielprojekt.
  def test_move_under_issue_needs_manage_subtasks_in_target_project
    result = apply(update(2, { parent_id: nil, project_id: 1 }, { parent_id: 5, project_id: 3 })).first
    assert_equal 'rejected', result[:status]
    assert_match(/Parent task/, result[:errors].first)
    assert_equal [1, nil], [Issue.find(2).project_id, Issue.find(2).parent_id]
  end

  def test_move_to_project_node_as_top_level
    result = apply(update(2, { parent_id: nil, project_id: 1 }, { parent_id: nil, project_id: 3 })).first
    assert_equal 'updated', result[:status]
    assert_equal 3, Issue.find(2).project_id
  end

  def test_move_to_project_without_add_permission_is_rejected
    Role.non_member.remove_permission!(:add_issues)
    result = apply(update(2, { parent_id: nil, project_id: 1 }, { parent_id: 5, project_id: 3 }), user: @dlopper).first
    assert_equal 'rejected', result[:status]
    assert_match(/Project/, result[:errors].first)
    issue = Issue.find(2)
    assert_equal [1, nil], [issue.project_id, issue.parent_id]
  end

  def test_move_keeps_children_of_other_projects
    parent = generate(subject: 'Wandert')
    foreign_child = generate(project_id: 3, parent_issue_id: parent.id)
    result = apply(update(parent.id, { parent_id: nil, project_id: 1 }, { parent_id: nil, project_id: 4 })).first
    assert_equal 'updated', result[:status]
    assert_equal 4, parent.reload.project_id
    assert_equal [3, parent.id], [foreign_child.reload.project_id, foreign_child.parent_id]
  end

  # Wandert das Oberticket nicht, darf das mitgemeinte Kind nicht allein das
  # Projekt wechseln.
  def test_project_change_of_child_is_skipped_when_parent_did_not_move
    parent = generate(subject: 'Bleibt')
    child = generate(subject: 'Kind', parent_issue_id: parent.id)
    results = apply(update(parent.id, { parent_id: 999, project_id: 1 }, { parent_id: 5, project_id: 3 }),
                    update(child.id, { project_id: 1 }, { project_id: 3 }))
    assert_equal %w[conflict skipped], statuses(results)
    assert_equal 'parent_failed', results[1][:reason]
    assert_equal 1, child.reload.project_id
  end

  def test_project_must_match_project_of_new_parent
    result = apply(update(2, { parent_id: nil, project_id: 1 }, { parent_id: 5, project_id: 4 })).first
    assert_equal 'skipped', result[:status]
    assert_equal [1, nil], [Issue.find(2).project_id, Issue.find(2).parent_id]
  end

  # --- Löschen ---

  def test_delete_leaf
    result = apply(delete(2)).first
    assert_equal 'deleted', result[:status]
    assert_equal 'i2', result[:key]
    assert_not Issue.exists?(2)
  end

  def test_delete_with_known_descendants
    parent = generate
    child = generate(parent_issue_id: parent.id)
    grandchild = generate(parent_issue_id: child.id)
    result = apply(delete(parent.id, descendants: [child.id, grandchild.id])).first
    assert_equal 'deleted', result[:status]
    assert_empty Issue.where(id: [parent.id, child.id, grandchild.id])
  end

  # Wer das Ticket seit dem gesehenen Stand geändert hat, entscheidet der Verlauf (siehe change_applier_delete_test.rb).
  def test_delete_conflict_when_changed
    seen = stamp(2)
    change_as(@dlopper, 2, subject: 'Von jemand anderem')
    result = apply(delete(2, updated_on: seen)).first
    assert_equal 'conflict', result[:status]
    assert_equal 'changed', result[:reason]
    assert Issue.exists?(2)
  end

  # Löschen nimmt Unteraufgaben mit. Hat jemand eine davon seit dem Laden
  # geändert, wird das nicht still mitgelöscht.
  def test_delete_conflict_when_descendant_changed
    parent = generate
    child = generate(parent_issue_id: parent.id)
    grandchild = generate(parent_issue_id: child.id)
    stamps = { child.id => '2000-01-01T00:00:00Z', grandchild.id => stamp(grandchild.id) }
    change = delete(parent.id, descendants: [child.id, grandchild.id])
    change[:base][:stamps] = stamps
    result = apply(change).first
    assert_equal 'conflict', result[:status]
    assert_equal 'descendant_changed', result[:reason]
    assert_equal [child.id], result[:ids]
    assert Issue.exists?(parent.id)
    assert Issue.exists?(child.id)
  end

  def test_delete_conflict_when_descendant_has_no_stamp
    parent = generate
    child = generate(parent_issue_id: parent.id)
    change = delete(parent.id, descendants: [child.id])
    change[:base][:stamps] = {}
    result = apply(change).first
    assert_equal %w[conflict descendant_changed], [result[:status], result[:reason]]
    assert Issue.exists?(child.id)
  end

  def test_delete_with_current_descendant_stamps
    parent = generate
    child = generate(parent_issue_id: parent.id)
    change = delete(parent.id, descendants: [child.id])
    change[:base][:stamps] = { child.id => stamp(child.id) }
    assert_equal 'deleted', apply(change).first[:status]
    assert_not Issue.exists?(child.id)
  end

  # Eigene Änderungen im selben Stapel zählen nicht als fremde: Die
  # Unteraufgabe wird umbenannt und danach mit dem Oberticket gelöscht.
  def test_delete_ignores_own_changes_to_descendants_in_the_same_batch
    parent = generate
    child = generate(parent_issue_id: parent.id, subject: 'Alt')
    Issue.where(id: child.id).update_all(updated_on: 1.hour.ago)
    change = delete(parent.id, descendants: [child.id])
    change[:base][:stamps] = { child.id => stamp(child.id) }
    results = apply(update(child.id, { subject: 'Alt' }, { subject: 'Neu' }), change)
    assert_equal %w[updated deleted], statuses(results)
  end

  def test_delete_with_malformed_stamps_is_rejected
    change = delete(2)
    change[:base][:stamps] = [1, 2]
    assert_equal 'rejected', apply(change).first[:status]
    assert Issue.exists?(2)
  end

  def test_delete_conflict_when_unknown_descendant
    parent = generate
    child = generate(parent_issue_id: parent.id)
    result = apply(delete(parent.id, descendants: [])).first
    assert_equal 'conflict', result[:status]
    assert_equal 'descendants', result[:reason]
    assert_equal 2, Issue.where(id: [parent.id, child.id]).count
  end

  def test_delete_rejected_with_time_entries
    result = apply(delete(1)).first
    assert_equal 'rejected', result[:status]
    assert result[:errors].first.present?
    assert Issue.exists?(1)
  end

  def test_delete_rejected_with_time_entries_on_descendant
    parent = generate
    child = generate(parent_issue_id: parent.id)
    TimeEntry.generate!(issue: child)
    result = apply(delete(parent.id, descendants: [child.id])).first
    assert_equal 'rejected', result[:status]
    assert_equal 2, Issue.where(id: [parent.id, child.id]).count
  end

  def test_delete_without_permission_is_rejected
    Role.find(2).remove_permission!(:delete_issues)
    result = apply(delete(2), user: @dlopper).first
    assert_equal 'rejected', result[:status]
    assert Issue.exists?(2)
  end

  def test_delete_rejected_when_descendant_may_not_be_deleted
    parent = generate
    child = generate(project_id: 3, parent_issue_id: parent.id) # dort ist jsmith Nichtmitglied
    result = apply(delete(parent.id, descendants: [child.id])).first
    assert_equal 'rejected', result[:status]
    assert_equal 2, Issue.where(id: [parent.id, child.id]).count
  end

  def test_delete_missing_issue_is_gone
    result = apply(delete(2).merge(id: 999_999)).first
    assert_equal 'gone', result[:status]
    assert_equal 'i999999', result[:key]
  end

  # Das Herausziehen ändert das Oberticket (Historie, abgeleitete Werte).
  # Das darf das Löschen im selben Stapel nicht als fremde Änderung werten.
  def test_delete_after_moving_child_out_in_same_batch
    parent = generate
    child = generate(parent_issue_id: parent.id)
    Issue.where(id: parent.id).update_all(updated_on: 1.hour.ago)
    results = apply(update(child.id, { parent_id: parent.id }, { parent_id: nil }), delete(parent.id, descendants: []))
    assert_equal %w[updated deleted], statuses(results)
    assert_not Issue.exists?(parent.id)
    assert_nil child.reload.parent_id
  end

  # Review Focus 2: Scheitert das Herausziehen, bleibt das Oberticket stehen.
  def test_delete_parent_is_blocked_when_moving_child_out_failed
    parent = generate
    child = generate(parent_issue_id: parent.id)
    results = apply(update(child.id, { parent_id: 999 }, { parent_id: nil }), delete(parent.id, descendants: []))
    assert_equal %w[conflict conflict], statuses(results)
    assert_equal 'descendants', results[1][:reason]
    assert_equal 2, Issue.where(id: [parent.id, child.id]).count
  end

  # --- Übergreifend ---

  def test_results_keep_input_order
    results = apply(delete(2), update(3, { subject: stored(3, :subject) }, { subject: 'X' }), create('n1', {}))
    assert_equal %w[deleted updated created], statuses(results)
    assert_equal %w[i2 i3 n1], results.map { |r| r[:key] }
  end

  def test_one_failure_does_not_stop_others
    results = apply(update(1, { subject: 'veraltet' }, { subject: 'X' }),
                    update(2, { subject: stored(2, :subject) }, { subject: 'Y' }),
                    create('n1', subject: ''), create('n2', subject: 'Geht'))
    assert_equal %w[conflict updated rejected created], statuses(results)
    assert_equal 'Y', Issue.find(2).subject
  end

  def test_malformed_changes_are_rejected
    results = apply('unsinn', { op: 'explode', id: 1 }, { op: 'update' }, { op: 'update', id: 1, base: 5, attrs: [] },
                    { op: 'create', key: 'x1', attrs: { project_id: 1 } }, { op: 'delete', id: 2 })
    assert_equal ['rejected'] * 6, statuses(results)
    assert Issue.exists?(2)
  end

  def test_duplicate_new_keys_are_rejected
    assert_no_difference 'Issue.count' do
      assert_equal %w[rejected rejected], statuses(apply(create('n1', {}), create('n1', {})))
    end
  end

  def test_closed_project_rejects_everything
    @project.close
    @project.reload
    assert_no_difference ['Issue.count', 'Journal.count'] do
      results = apply(create('n1', {}), update(2, { subject: stored(2, :subject) }, { subject: 'X' }), delete(3))
      assert_equal %w[rejected rejected rejected], statuses(results)
    end
  end

  def test_acts_as_given_user_and_restores_current_user
    User.current = User.find(1)
    apply(update(2, { subject: stored(2, :subject) }, { subject: 'X' }))
    assert_equal User.find(1), User.current
    assert_equal @jsmith, Issue.find(2).journals.order(:id).last.user
  end

  def test_notifications_are_sent_as_usual
    apply(update(2, { subject: stored(2, :subject) }, { subject: 'Mit Nachricht' }))
    mail = ActionMailer::Base.deliveries.last
    assert_not_nil mail
    assert_match(/Mit Nachricht/, mail.subject)
  end

  # Zeichnet auf, welche Hooks mit welchem Kontext gerufen wurden.
  class HookRecorder
    attr_reader :calls

    def initialize(fail_on: nil)
      @calls = []
      @fail_on = fail_on
    end

    def call_hook(name, context = {})
      @calls << [name, context]
      raise 'Hook kaputt' if name == @fail_on
    end
  end

  def test_hooks_are_called_like_in_issues_controller
    recorder = HookRecorder.new
    apply(create('n1', subject: 'Mit Hook'), update(2, { subject: stored(2, :subject) }, { subject: 'X' }), controller: recorder)
    assert_equal %i[controller_issues_new_before_save controller_issues_new_after_save
                    controller_issues_edit_before_save controller_issues_edit_after_save],
                 recorder.calls.map(&:first)
    new_context = recorder.calls[0][1]
    assert_equal 'Mit Hook', new_context[:issue].subject
    assert_equal 'Mit Hook', new_context[:params][:issue][:subject]
    assert_equal Project.find(1), new_context[:project]
    edit_context = recorder.calls[2][1]
    assert_equal 2, edit_context[:issue].id
    assert_equal 'X', edit_context[:params][:issue][:subject]
    assert_kind_of Journal, edit_context[:journal]
    assert edit_context.key?(:time_entry)
  end

  def test_after_hook_is_not_called_when_saving_fails
    recorder = HookRecorder.new
    apply(create('n1', subject: ''), controller: recorder)
    assert_equal [:controller_issues_new_before_save], recorder.calls.map(&:first)
  end

  def test_error_inside_a_change_is_reported_and_rolled_back
    recorder = HookRecorder.new(fail_on: :controller_issues_edit_after_save)
    results = apply(update(2, { subject: stored(2, :subject) }, { subject: 'X' }),
                    update(3, { priority_id: 4 }, { priority_id: 6 }), controller: recorder)
    assert_equal %w[rejected rejected], statuses(results)
    assert results[0][:errors].first.present?
    assert_not_equal 'X', Issue.find(2).subject
    assert_equal 4, Issue.find(3).priority_id
  end

  # --- Was nach dem Festschreiben scheitert ---

  # Redmine benachrichtigt, trägt Beobachter ein und vermerkt die Unteraufgabe am Oberticket erst, wenn das Ticket
  # festgeschrieben ist. Scheitert das (die Warteschlange für Mails ist nicht erreichbar), steht das Ticket trotzdem
  # da: Das Ergebnis sagt das, und der Fehler steht im Protokoll. „Abgelehnt“ hieße, die Karte sendet es noch einmal.
  def test_an_error_after_the_commit_does_not_turn_a_created_issue_into_a_rejected_one
    %i[send_notification add_auto_watcher create_parent_issue_journal].each_with_index do |step, n|
      after_commit_fails(Issue, step) do
        assert_equal ['created'], statuses(apply(create('n1', subject: "Nacharbeit #{n}", parent_id: 1))), step
      end
      assert_equal 1, Issue.where(subject: "Nacharbeit #{n}").count, step
    end
  end

  # Ein veralteter Stand am Oberticket, wenn die Unteraufgabe schon steht: Wiederholt würde sie ein zweites Mal angelegt.
  def test_a_stale_object_after_the_commit_does_not_create_the_issue_twice
    after_commit_fails(Issue, :create_parent_issue_journal, ActiveRecord::StaleObjectError.new) do
      assert_equal ['created'], statuses(apply(create('n1', subject: 'Nur einmal', parent_id: 1)))
    end
    assert_equal 1, Issue.where(subject: 'Nur einmal').count
  end

  # Was daran hängt, geht weiter: die Unteraufgabe unter dem eben angelegten Ticket.
  def test_the_batch_goes_on_after_an_error_after_the_commit
    after_commit_fails(Issue, :send_notification) do
      assert_equal %w[created created], statuses(apply(create('n1', subject: 'Oben'), create('n2', subject: 'Unten', parent_id: 'n1')))
    end
    assert_equal Issue.find_by(subject: 'Oben'), Issue.find_by(subject: 'Unten').parent
  end

  def test_an_error_after_the_commit_does_not_turn_an_update_or_a_delete_into_a_rejected_one
    [RuntimeError.new('Warteschlange nicht erreichbar'), ActiveRecord::StaleObjectError.new].each_with_index do |error, n|
      after_commit_fails(Journal, :send_notification, error) do
        assert_equal ['updated'], statuses(apply(update(2, { subject: stored(2, :subject) }, { subject: "Neu #{n}" })))
      end
      assert_equal ["Neu #{n}", 1], [Issue.find(2).subject, JournalDetail.where(prop_key: 'subject', value: "Neu #{n}").count]

      child = generate(subject: 'Weg damit', parent_issue_id: 3)
      after_commit_fails(Issue, :create_parent_issue_journal, error) do
        assert_equal ['deleted'], statuses(apply(delete(child.id)))
      end
      assert_not Issue.exists?(child.id)
    end
  end

  # Reißt die Verbindung genau beim Festschreiben, weiß niemand, ob es gilt. „Abgelehnt“ wäre geraten: Das ganze
  # Speichern endet hier, und die Karte sieht nach.
  def test_an_uncertain_commit_ends_the_whole_batch
    logged = errors_logged
    results = nil
    assert_raises(AttoWbs::Commit::Uncertain) do
      commit_fails(ActiveRecord::ConnectionFailed.new('server closed the connection')) do
        results = apply(create('n1', subject: 'Ungewiss'), create('n2', subject: 'Danach'))
      end
    end
    assert_nil results
    assert_equal 0, Issue.where(subject: 'Danach').count
    assert_equal 1, logged.count { |text| text.include?('server closed the connection') }
  end

  # Sagt die Datenbank beim Festschreiben selbst, dass sie die Änderung zurückgenommen hat, steht „nicht gespeichert“ fest.
  def test_a_commit_the_database_refused_is_a_rejected_change
    refused = ActiveRecord::LockWaitTimeout.new('Lock wait timeout exceeded')
    results = commit_fails(refused) { apply(create('n1', subject: 'Zurück'), create('n2', subject: 'Danach')) }
    assert_equal %w[rejected created], statuses(results)
    assert_equal [0, 1], %w[Zurück Danach].map { |subject| Issue.where(subject: subject).count }
  end

  # Standen sich nur zwei im Weg (AttoWbs::Retry), geht dieselbe Änderung noch einmal hinaus – genau einmal steht sie dann da.
  def test_a_change_that_got_in_the_way_of_another_is_tried_again
    AttoWbs::Retry.stubs(:wait)
    results = commit_fails(ActiveRecord::Deadlocked.new('Deadlock found')) { apply(create('n1', subject: 'Doch'), create('n2', subject: 'Danach')) }
    assert_equal %w[created created], statuses(results)
    assert_equal [1, 1], %w[Doch Danach].map { |subject| Issue.where(subject: subject).count }
  end

  # --- Schlüssel ---

  # Nur ein Schlüssel, wie die Karte ihn vergibt, kommt zurück – nicht, was immer jemand als Schlüssel schickt.
  def test_only_a_usable_key_is_echoed
    { 'n7' => 'n7', 'n999999999' => 'n999999999', 'n1234567890' => nil, 'x' * 100_000 => nil, "n1\n" => nil, 'i1' => nil }.each do |key, echoed|
      result = apply(create(key, subject: '')).first
      assert_equal ['rejected', echoed], [result[:status], result[:key]], key[0, 20]
    end
  end

  # --- Benutzerdefinierte Felder ---
  # Felder für Tracker 1 in Projekt 1: 1 Database (Liste: MySQL, PostgreSQL,
  # Oracle), 2 Searchable field (Text), 6 Float field, 8 Custom date.

  def cf(issue_id, field_id)
    Issue.find(issue_id).custom_field_value(field_id)
  end

  # Feld 2 hat in den Testdaten den Vorgabewert „Default string“. Ohne ihn
  # beginnt ein neues Ticket mit leerem Feld.
  def generate_plain(attrs = {})
    IssueCustomField.where(id: 2).update_all(default_value: nil)
    generate(attrs)
  end

  def test_create_without_a_custom_value_takes_redmines_default
    result = apply(create('n1', tracker_id: 1)).first
    assert_equal 'Default string', cf(result[:id], 2)
  end

  def test_update_from_the_default_value
    issue = generate
    assert_equal ['updated'], statuses(apply(update(issue.id, { cf_2: 'Default string' }, { cf_2: 'abc' })))
    assert_equal 'abc', cf(issue.id, 2)
  end

  # Fehlerhaft aufgebaut: abgelehnt mit der Meldung dafür, nicht mit einer von Redmine.
  def assert_malformed(results)
    assert_equal [['rejected', [I18n.t('atto_wbs.errors.invalid_change')]]], results.map { |r| r.values_at(:status, :errors) }
  end

  def test_update_sets_a_custom_text_field
    issue = generate_plain
    result = apply(update(issue.id, { cf_2: nil }, { cf_2: 'abc' }))
    assert_equal ['updated'], statuses(result)
    assert_equal 'abc', cf(issue.id, 2)
    detail = issue.journals.last.details.first
    assert_equal %w[cf 2 abc], [detail.property, detail.prop_key, detail.value]
  end

  def test_update_clears_a_custom_field
    issue = generate_plain(custom_field_values: { '2' => 'abc' })
    result = apply(update(issue.id, { cf_2: 'abc' }, { cf_2: nil }))
    assert_equal ['updated'], statuses(result)
    assert cf(issue.id, 2).blank?
  end

  def test_update_custom_and_core_field_in_one_journal
    issue = generate_plain
    result = apply(update(issue.id, { cf_2: nil, subject: issue.subject }, { cf_2: 'abc', subject: 'Neu benannt' }))
    assert_equal ['updated'], statuses(result)
    assert_equal 1, issue.journals.count
    assert_equal ['Neu benannt', 'abc'], [issue.reload.subject, cf(issue.id, 2)]
  end

  def test_update_list_field_with_unknown_value_is_rejected_with_redmines_message
    issue = generate_plain
    result = apply(update(issue.id, { cf_1: nil }, { cf_1: 'Sybase' })).first
    assert_equal 'rejected', result[:status]
    assert_match(/Database/, result[:errors].join)
    assert cf(issue.id, 1).blank?
  end

  def test_update_date_and_float_fields_are_checked_by_redmine
    issue = generate_plain
    result = apply(update(issue.id, { cf_8: nil, cf_6: nil }, { cf_8: '2026-12-24', cf_6: '1.5' }))
    assert_equal ['updated'], statuses(result)
    assert_equal ['2026-12-24', '1.5'], [cf(issue.id, 8), cf(issue.id, 6)]
    result = apply(update(issue.id, { cf_8: '2026-12-24' }, { cf_8: 'morgen' })).first
    assert_equal 'rejected', result[:status]
    assert_equal '2026-12-24', cf(issue.id, 8)
  end

  def test_update_multiple_field_takes_a_list
    IssueCustomField.find(1).update!(multiple: true)
    issue = generate_plain
    result = apply(update(issue.id, { cf_1: [] }, { cf_1: %w[Oracle MySQL] }))
    assert_equal ['updated'], statuses(result)
    assert_equal %w[MySQL Oracle], cf(issue.id, 1).sort
  end

  def test_update_multiple_field_ignores_the_order_of_values
    IssueCustomField.find(1).update!(multiple: true)
    issue = generate_plain(custom_field_values: { '1' => %w[Oracle MySQL] })
    result = apply(update(issue.id, { cf_1: %w[MySQL Oracle] }, { cf_1: %w[Oracle PostgreSQL] }))
    assert_equal ['updated'], statuses(result)
    assert_equal %w[Oracle PostgreSQL], cf(issue.id, 1).sort
    assert_equal ['unchanged'], statuses(apply(update(issue.id, { cf_1: %w[MySQL] }, { cf_1: %w[PostgreSQL Oracle] })))
  end

  def test_update_multiple_field_can_be_emptied
    IssueCustomField.find(1).update!(multiple: true)
    issue = generate_plain(custom_field_values: { '1' => %w[Oracle] })
    assert_equal ['updated'], statuses(apply(update(issue.id, { cf_1: %w[Oracle] }, { cf_1: [] })))
    assert_equal [], cf(issue.id, 1).reject(&:blank?)
  end

  def test_update_list_for_a_single_field_is_malformed
    issue = generate_plain
    assert_malformed apply(update(issue.id, { cf_2: nil }, { cf_2: %w[a b] }))
  end

  def test_update_custom_field_with_malformed_value_is_malformed
    issue = generate_plain
    [5, { 'a' => 1 }, [1, 2], true].each do |value|
      assert_malformed apply(update(issue.id, { cf_2: nil }, { cf_2: value }))
    end
    assert cf(issue.id, 2).blank?
  end

  def test_update_unknown_custom_field_is_malformed
    issue = generate_plain
    assert_malformed apply(update(issue.id, { cf_99999: nil }, { cf_99999: 'x' }))
    assert_malformed apply(update(issue.id, { cf_4: nil }, { cf_4: 'x' })) # Feld für Benutzer, nicht für Tickets
  end

  def test_update_custom_field_without_base_is_malformed
    issue = generate_plain
    assert_malformed apply(update(issue.id, {}, { cf_2: 'x' }))
  end

  def test_update_custom_field_conflict_when_changed_by_other
    issue = generate_plain
    other = Issue.find(issue.id)
    other.init_journal(@dlopper)
    other.custom_field_values = { '2' => 'fremd' }
    other.save!
    result = apply(update(issue.id, { cf_2: nil }, { cf_2: 'meins' })).first
    assert_equal 'conflict', result[:status]
    conflict = result[:fields]['cf_2']
    assert_equal %w[meins fremd], [conflict[:mine], conflict[:theirs]]
    assert_equal 'Dave Lopper', conflict[:by]
    assert_equal 'Searchable field', conflict[:label]
    assert_equal 'fremd', cf(issue.id, 2)
  end

  def test_update_custom_field_no_conflict_when_other_field_changed
    issue = generate_plain
    change_as(@dlopper, issue.id, subject: 'Von anderen umbenannt')
    assert_equal ['updated'], statuses(apply(update(issue.id, { cf_2: nil }, { cf_2: 'meins' })))
    assert_equal ['Von anderen umbenannt', 'meins'], [issue.reload.subject, cf(issue.id, 2)]
  end

  def test_update_custom_field_already_at_the_wanted_value_is_unchanged
    issue = generate_plain(custom_field_values: { '2' => 'gleich' })
    assert_equal ['unchanged'], statuses(apply(update(issue.id, { cf_2: nil }, { cf_2: 'gleich' })))
  end

  def test_update_custom_field_invisible_for_the_role_is_rejected
    IssueCustomField.find(2).update!(visible: false, role_ids: [1])
    issue = generate_plain
    result = apply(update(issue.id, { cf_2: nil }, { cf_2: 'x' }), user: @dlopper).first
    assert_equal 'rejected', result[:status]
    assert cf(issue.id, 2).blank?
    assert_equal ['updated'], statuses(apply(update(issue.id, { cf_2: nil }, { cf_2: 'x' })))
  end

  def test_invisible_custom_field_does_not_leak_through_a_conflict
    IssueCustomField.find(2).update!(visible: false, role_ids: [1])
    issue = generate_plain(custom_field_values: { '2' => 'geheim' })
    result = apply(update(issue.id, { cf_2: nil }, { cf_2: 'x' }), user: @dlopper).first
    assert_equal 'rejected', result[:status]
    assert_not_includes result.to_json, 'geheim'
  end

  def test_update_custom_field_readonly_by_workflow_is_rejected
    issue = generate_plain
    WorkflowPermission.create!(role_id: 1, tracker_id: 1, old_status_id: issue.status_id, field_name: '2', rule: 'readonly')
    result = apply(update(issue.id, { cf_2: nil }, { cf_2: 'x' })).first
    assert_equal 'rejected', result[:status]
    assert_match(/Searchable field/, result[:errors].join)
  end

  def test_update_custom_field_the_tracker_lacks_is_rejected
    issue = generate(tracker_id: 2) # Feld 1 gibt es nur für Tracker 1
    result = apply(update(issue.id, { cf_1: nil }, { cf_1: 'MySQL' })).first
    assert_equal 'rejected', result[:status]
  end

  # --- Befunde der Prüfung Etappe 4 ---

  def test_custom_field_the_ticket_lacks_never_yields_a_conflict
    issue = generate(tracker_id: 2) # Feld 1 (Database) gibt es nur für Tracker 1
    result = apply(update(issue.id, { cf_1: 'x' }, { cf_1: 'MySQL' })).first
    assert_equal 'rejected', result[:status]
    assert_nil result[:fields]
  end

  def test_custom_field_the_ticket_lacks_does_not_leak_its_name_or_history
    IssueCustomField.find(1).update!(visible: false, role_ids: [1])
    issue = generate(tracker_id: 1, custom_field_values: { '1' => 'MySQL' })
    issue.init_journal(@jsmith)
    issue.tracker_id = 2 # das Feld fällt weg, seine Änderung bleibt im Verlauf
    issue.save!
    result = apply(update(issue.id, { cf_1: 'x' }, { cf_1: 'PostgreSQL' }), user: @dlopper).first
    assert_equal 'rejected', result[:status]
    assert_no_match(/Database|MySQL|#{@jsmith.name}/, result.to_json)
  end

  def test_create_drops_a_custom_value_of_a_field_the_tracker_lacks
    # Feld 1 (Database) gibt es nur für Tracker 1, Feld 2 auch für Tracker 3
    result = apply(create('n1', tracker_id: 3, cf_1: 'MySQL', cf_2: 'bleibt')).first
    assert_equal 'created', result[:status], result.inspect
    issue = Issue.find(result[:id])
    assert_equal 3, issue.tracker_id
    assert_equal 'bleibt', cf(issue.id, 2)
    assert_nil issue.custom_value_for(1)
  end

  def test_create_still_refuses_a_custom_value_the_ticket_has_but_must_not_set
    WorkflowPermission.create!(role_id: 1, tracker_id: 1, old_status_id: 1, field_name: '2', rule: 'readonly')
    result = apply(create('n1', tracker_id: 1, cf_2: 'x')).first
    assert_equal 'rejected', result[:status]
  end

  def test_create_with_custom_field
    result = apply(create('n1', cf_2: 'von Anfang an')).first
    assert_equal 'created', result[:status]
    assert_equal 'von Anfang an', cf(result[:id], 2)
  end

  def test_create_needs_a_required_custom_field
    IssueCustomField.find(2).update!(is_required: true, default_value: nil)
    result = apply(create('n1', {})).first
    assert_equal 'rejected', result[:status]
    assert_match(/Searchable field/, result[:errors].join)
    assert_equal 'created', apply(create('n1', cf_2: 'da')).first[:status]
  end

  def test_custom_fields_reach_the_hooks_like_from_redmines_form
    recorder = HookRecorder.new
    issue = generate_plain
    apply(update(issue.id, { cf_2: nil }, { cf_2: 'abc' }), controller: recorder)
    context = recorder.calls.find { |name, _| name == :controller_issues_edit_before_save }.last
    assert_equal 'abc', context[:params][:issue][:custom_field_values]['2']
  end

  def test_update_custom_field_together_with_the_tracker_that_has_it
    issue = generate(tracker_id: 2)
    result = apply(update(issue.id, { tracker_id: 2, cf_1: nil }, { tracker_id: 1, cf_1: 'MySQL' }))
    assert_equal ['updated'], statuses(result)
    assert_equal [1, 'MySQL'], [issue.reload.tracker_id, cf(issue.id, 1)]
  end

  def test_rejection_of_an_invisible_custom_field_does_not_name_it
    IssueCustomField.find(2).update!(visible: false, role_ids: [1])
    issue = generate_plain
    result = apply(update(issue.id, { cf_2: nil }, { cf_2: 'x' }), user: @dlopper).first
    assert_not_includes result.to_json, 'Searchable'
  end

  def test_whitespace_only_custom_value_is_kept_apart_from_empty
    issue = generate_plain(custom_field_values: { '2' => 'abc' })
    assert_equal ['updated'], statuses(apply(update(issue.id, { cf_2: 'abc' }, { cf_2: '' })))
    assert cf(issue.id, 2).blank?
    assert_equal ['unchanged'], statuses(apply(update(issue.id, { cf_2: 'abc' }, { cf_2: nil })))
  end
  # --- Von einem Oberticket außerhalb der Karte lösen ---

  test 'löst ein Ticket von seinem Oberticket außerhalb der Karte' do
    Setting.cross_project_subtasks = 'system'
    outside = Issue.find(4) # Projekt 2, nicht in der Karte
    child = generate(subject: 'Hängt draußen', parent_issue_id: outside.id)
    assert_equal outside.id, child.reload.parent_id

    result = apply(update(child.id, { parent_id: outside.id, project_id: 1 }, { parent_id: nil, project_id: 1 })).first
    assert_equal 'updated', result[:status]
    assert_nil child.reload.parent_id
    assert_equal 1, child.project_id
  end

  test 'lösen: hängt das Ticket inzwischen an einem anderen Oberticket, ist das ein Konflikt' do
    Setting.cross_project_subtasks = 'system'
    outside = Issue.find(4)
    child = generate(subject: 'Hängt draußen', parent_issue_id: outside.id)
    child.update!(parent_issue_id: 1) # jemand hat es inzwischen in die Karte gehängt

    result = apply(update(child.id, { parent_id: outside.id, project_id: 1 }, { parent_id: nil, project_id: 1 })).first
    assert_equal 'conflict', result[:status]
    assert_equal 1, child.reload.parent_id
  end

end
