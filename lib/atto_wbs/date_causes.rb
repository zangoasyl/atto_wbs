# frozen_string_literal: true

module AttoWbs
  # Wer hat die Termine eines Tickets verschoben, wenn an ihm selbst kein Eintrag im Verlauf steht?
  #
  # Redmine reicht eine Verschiebung weiter: an das Folgeticket einer Beziehung („Vorgänger von“), an die Unteraufgaben
  # eines Folgetickets und – hochgerechnet – an das Oberticket. Einen Eintrag schreibt es dabei nur, solange die Kette
  # von Ticket zu Folgeticket geht. Sobald ein Oberticket dazwischenliegt, geschieht der Rest still:
  #   – hochrechnen: Die Unteraufgabe verschiebt ihr Oberticket still, und mit ihm dessen Folgetickets;
  #   – verteilen: Ein Vorgänger verschiebt ein Oberticket, indem er dessen Unteraufgaben still verschiebt.
  # Die Ursache steht aber im Verlauf: an dem Ticket, bei dem die Kette begann. Diese Klasse geht die Kette rückwärts –
  # auch über Vorgänger, die inzwischen keine mehr sind – und sagt je Ticket, ob dort eigene (own?) oder fremde
  # (foreign?) Einträge stehen. Gibt es einen früheren Vorgänger nicht mehr, ist mit ihm sein Verlauf weg: Das gilt als
  # fremd. Eine Beziehung, die mit einem gelöschten Vorgänger verschwand, hinterlässt gar nichts; dafür sagt settled?,
  # ob der Termin der ist, den die Vorgänger von jetzt ergeben.
  #
  # Rechnet Redmine die Termine der Obertickets nicht hoch (Einstellung „unabhängig“), geschieht nichts still.
  #
  # Geladen und verfolgt wird die Kette für alle Tickets zusammen: Der Aufwand wächst mit ihrer Länge, nicht mit der Zahl
  # der Fragen.
  class DateCauses
    include Redmine::Utils::DateCalculation

    ATTRIBUTES = %w[start_date due_date].freeze
    RELATIONS = [IssueRelation::TYPE_PRECEDES, IssueRelation::TYPE_FOLLOWS].freeze

    # ids: die Tickets, nach denen gefragt wird; since: die Verlaufseinträge seit dem gesehenen Stand (Journal-Scope);
    # own: ->(Benutzernummer) – ist das die Person selbst?
    def initialize(ids, since, own)
      @derived = Setting.parent_issue_dates == 'derived'
      @children = Hash.new { |hash, key| hash[key] = [] }
      @parent = {}
      @before = Hash.new { |hash, key| hash[key] = [] } # Vorgänger, jetzige und frühere
      @delays = Hash.new { |hash, key| hash[key] = [] } # nur die jetzigen: [[Nummer, Abstand]]
      load_chain(ids, since)
      load_entries(since)
      states = states_from(ids)
      @mine = reached(states) { |user_id| own.call(user_id) }
      @others = reached(states) { |user_id| !own.call(user_id) }
    end

    # Hat die Person selbst etwas geändert, das die Termine dieses Tickets still verschieben konnte?
    def own?(id)
      @mine.include?([id, :silent])
    end

    # Hat jemand anderes etwas geändert, das die Termine dieses Tickets verschieben konnte – still oder nicht?
    def foreign?(id)
      @others.include?([id, :all])
    end

    # Beginnt das Ticket dann, wann es die Vorgänger von jetzt – seine und die seiner Obertickets – verlangen? Ja auch, wenn
    # es keine gibt.
    def settled?(id, start_date)
      @dates ||= Issue.where(id: @delays.values.flatten(1).map(&:first)).pluck(:id, :start_date, :due_date).to_h { |other, from, to| [other, to || from] }
      starts = []
      current = id
      while current
        @delays.fetch(current, []).each { |other, delay| starts << add_working_days(@dates[other], 1 + delay.to_i) if @dates[other] }
        current = @parent[current]
      end
      starts.empty? || start_date == next_working_date(starts.max)
    end

    private

    # Ein Schritt rückwärts. Wie ein Ticket erreicht wurde, entscheidet, was zählt:
    #   :all     Jede Verschiebung dieses Tickets kommt an – auch die aus seinem eigenen Eintrag.
    #   :silent  Nur was es selbst still verschob: sein eigener Termin-Eintrag nicht, eine verlorene Unteraufgabe schon.
    #   :above   Ein Oberticket: Es verteilt, was seine Vorgänger auslösen; seine übrigen Unteraufgaben zählen nicht.
    def steps(state)
      id, role = state
      children = @children.fetch(id, [])
      # Ein Oberticket verschiebt sich über seine Unteraufgaben, also immer still.
      passed = role == :silent && children.empty? ? :silent : :all
      found = @before.fetch(id, []).map { |other| [other, passed] }
      found.concat(children.map { |child| [child, :all] }) unless role == :above
      found << [@parent[id], :above] if @parent[id]
      found
    end

    def counts?(kind, role)
      return false if kind == :child && !@derived

      case role
      when :all then true
      when :above then kind == :relation
      else kind == :child
      end
    end

    # { Zustand => [Zustände, die zu ihm führen] } für alles, was von diesen Tickets aus zu erreichen ist.
    def states_from(ids)
      back = {}
      queue = ids.uniq.flat_map { |id| [[id, :silent], [id, :all]] }
      queue.each { |state| back[state] = [] }
      while (state = queue.shift)
        steps(state).each do |following|
          queue << following unless back.key?(following)
          (back[following] ||= []) << state
        end
      end
      back
    end

    # Von welchen Zuständen aus ist ein zählender Eintrag einer Person zu erreichen, die der Block meint?
    def reached(back)
      queue = back.keys.select { |id, role| @entries.fetch(id, []).any? { |kind, user_id| counts?(kind, role) && yield(user_id) } }
      found = queue.to_set
      while (state = queue.shift)
        back[state].each { |earlier| queue << earlier if found.add?(earlier) }
      end
      found
    end

    # Lädt die Kette rückwärts, je Runde ein Schritt für alle Tickets zusammen.
    def load_chain(ids, since)
      full = ids.uniq
      above = []
      @full = Set.new
      @above = Set.new
      until full.empty? && above.empty?
        @full.merge(full)
        @above.merge(above)
        step = full | above
        load_family(full, step) if @derived
        load_predecessors(step, since)
        full = (full.flat_map { |id| @children.fetch(id, []) } + step.flat_map { |id| @before.fetch(id, []) }).uniq.reject { |id| @full.include?(id) }
        above = step.filter_map { |id| @parent[id] }.uniq.reject { |id| @above.include?(id) }
      end
    end

    def load_family(full, step)
      Issue.where(parent_id: full).pluck(:parent_id, :id).each { |parent, child| @children[parent] << child }
      Issue.where(id: step).where.not(parent_id: nil).pluck(:id, :parent_id).each { |id, parent| @parent[id] = parent }
    end

    def load_predecessors(step, since)
      IssueRelation.where(relation_type: IssueRelation::TYPE_PRECEDES, issue_to_id: step).pluck(:issue_to_id, :issue_from_id, :delay).each do |id, other, delay|
        @before[id] |= [other]
        @delays[id] |= [[other, delay]]
      end
      # Wer eine Beziehung löst, steht im Verlauf beider Tickets: am Folgeticket mit der Nummer des früheren Vorgängers.
      since.where(journalized_type: 'Issue', journalized_id: step).joins(:details)
           .where(journal_details: { property: 'relation', prop_key: IssueRelation::TYPE_FOLLOWS }).where.not(journal_details: { old_value: nil })
           .distinct.pluck(:journalized_id, "#{JournalDetail.table_name}.old_value").each { |id, other| @before[id] |= [other.to_i] }
    end

    # { Ticketnummer => [[Art, Benutzernummer]] } – nur Einträge, die Termine verschieben können.
    def load_entries(since)
      known = (@full | @above).to_a
      kinds = { ['attr', ATTRIBUTES] => :dates, ['attr', %w[child_id]] => :child, ['relation', RELATIONS] => :relation }
      @entries = Hash.new { |hash, key| hash[key] = [] }
      kinds.each do |(property, names), kind|
        since.where(journalized_type: 'Issue', journalized_id: known).joins(:details)
             .where(journal_details: { property: property, prop_key: names }).distinct.pluck(:journalized_id, :user_id)
             .each { |id, user_id| @entries[id] << [kind, user_id] }
      end
      (known - Issue.where(id: known).ids).each { |id| @entries[id] << [:dates, nil] }
    end
  end
end
