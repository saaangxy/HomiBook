import { Pressable, TextInput, View } from 'react-native';
import type { RecurringHolidayPolicy, RecurringScheduleRule, ScheduleRuleKind } from '@homibook/core';
import {
  HOLIDAY_POLICIES,
  HOLIDAY_POLICY_LABELS,
  SCHEDULE_RULE_KINDS,
  SCHEDULE_RULE_KIND_LABELS,
  WEEKDAY_LABELS,
  describeScheduleRule,
  ruleToCron,
} from '@homibook/core';
import { useTheme, alpha } from '@/theme';
import { Text } from '@/components/ui/Text';
import { CronExpressionEditor } from '@/components/ui/CronExpressionEditor';
import { DatePicker } from '@/components/ui/DatePicker';

interface Props {
  rule: RecurringScheduleRule;
  holidayPolicy: RecurringHolidayPolicy;
  onChange: (rule: RecurringScheduleRule) => void;
  onHolidayPolicyChange: (policy: RecurringHolidayPolicy) => void;
}

function todayString(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const MONTHLY_DAY_OPTIONS: Array<number | 'last'> = [
  ...Array.from({ length: 31 }, (_, i) => i + 1),
  'last',
];

// 固定收支周期规则编辑器（移动端）：与 Web 端 RecurringScheduleEditor 对齐
export function RecurringScheduleEditor({ rule, holidayPolicy, onChange, onHolidayPolicyChange }: Props) {
  const { colors } = useTheme();
  const inputStyle = {
    backgroundColor: colors.elevated,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 6,
    color: colors.foreground,
    fontSize: 12,
  } as const;

  const chipStyle = (active: boolean) => ({
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: active ? colors.primary : colors.border,
    backgroundColor: active ? alpha(colors.primary, 0.12) : colors.elevated,
  });

  const changeKind = (nextKind: ScheduleRuleKind) => {
    const prevTime = rule.kind !== 'cron' ? { hour: rule.hour, minute: rule.minute } : { hour: 0, minute: 0 };
    switch (nextKind) {
      case 'daily':
        onChange({ kind: 'daily', ...prevTime });
        break;
      case 'weekly':
        onChange({ kind: 'weekly', intervalWeeks: 1, weekdays: [1], ...prevTime, anchorDate: todayString() });
        break;
      case 'monthly':
        onChange({ kind: 'monthly', days: [1], ...prevTime });
        break;
      case 'yearly':
        onChange({ kind: 'yearly', months: [1], days: [1], ...prevTime });
        break;
      case 'cron':
        onChange({ kind: 'cron', expr: ruleToCron(rule) || '0 0 * * *' });
        break;
    }
  };

  const updateTime = (hour: number, minute: number) => {
    if (rule.kind === 'cron') return;
    onChange({ ...rule, hour, minute });
  };

  const toggleYearMonth = (month: number) => {
    if (rule.kind !== 'yearly') return;
    const active = rule.months.includes(month);
    const next = active ? rule.months.filter((m) => m !== month) : [...rule.months, month];
    if (next.length === 0) return;
    onChange({ ...rule, months: next.sort((a, b) => a - b) });
  };

  const toggleYearDay = (day: number) => {
    if (rule.kind !== 'yearly') return;
    const active = rule.days.includes(day);
    const next = active ? rule.days.filter((d) => d !== day) : [...rule.days, day];
    if (next.length === 0) return;
    onChange({ ...rule, days: next.sort((a, b) => a - b) });
  };

  const toggleMonthDay = (day: number | 'last') => {
    if (rule.kind !== 'monthly') return;
    const active = rule.days.includes(day);
    const next = active ? rule.days.filter((d) => d !== day) : [...rule.days, day];
    if (next.length === 0) return;
    const numbers = next.filter((d): d is number => d !== 'last').sort((a, b) => a - b);
    const hasLast = next.includes('last');
    onChange({ ...rule, days: [...numbers, ...(hasLast ? ['last' as const] : [])] });
  };

  const timeRow = rule.kind !== 'cron' ? (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
      <Text style={{ fontSize: 12, color: colors.mutedForeground }}>时间</Text>
      <TextInput
        value={String(rule.hour).padStart(2, '0')}
        onChangeText={(v) => updateTime(Math.min(23, Math.max(0, parseInt(v) || 0)), rule.minute)}
        keyboardType="number-pad"
        style={[inputStyle, { width: 40, textAlign: 'center' }]}
      />
      <Text style={{ fontSize: 12, color: colors.mutedForeground }}>:</Text>
      <TextInput
        value={String(rule.minute).padStart(2, '0')}
        onChangeText={(v) => updateTime(rule.hour, Math.min(59, Math.max(0, parseInt(v) || 0)))}
        keyboardType="number-pad"
        style={[inputStyle, { width: 40, textAlign: 'center' }]}
      />
    </View>
  ) : null;

  return (
    <View style={{ gap: 10 }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        {SCHEDULE_RULE_KINDS.map((kind) => (
          <Pressable key={kind} onPress={() => changeKind(kind)} style={chipStyle(rule.kind === kind)}>
            <Text style={{ fontSize: 12.5, color: rule.kind === kind ? colors.primary : colors.foreground, fontWeight: rule.kind === kind ? '600' : '400' }}>
              {SCHEDULE_RULE_KIND_LABELS[kind]}
            </Text>
          </Pressable>
        ))}
      </View>

      <View style={{ borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.elevated, padding: 10 }}>
        {rule.kind === 'cron' && (
          <CronExpressionEditor
            cron={rule.expr}
            holidayPolicy={holidayPolicy}
            onChange={(expr) => onChange({ kind: 'cron', expr })}
          />
        )}

        {rule.kind === 'daily' && (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Text style={{ fontSize: 12, color: colors.mutedForeground }}>每天</Text>
            {timeRow}
          </View>
        )}

        {rule.kind === 'weekly' && (
          <View style={{ gap: 10 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
              <Text style={{ fontSize: 12, color: colors.mutedForeground }}>每</Text>
              <TextInput
                value={String(rule.intervalWeeks)}
                onChangeText={(v) => {
                  const n = Math.min(52, Math.max(1, parseInt(v) || 1));
                  onChange({ ...rule, intervalWeeks: n });
                }}
                keyboardType="number-pad"
                style={[inputStyle, { width: 48, textAlign: 'center' }]}
              />
              <Text style={{ fontSize: 12, color: colors.mutedForeground }}>周</Text>
              {timeRow}
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {WEEKDAY_LABELS.map((label, idx) => {
                const activeDay = rule.weekdays.includes(idx);
                return (
                  <Pressable
                    key={idx}
                    onPress={() => {
                      const next = activeDay
                        ? rule.weekdays.filter((d) => d !== idx)
                        : [...rule.weekdays, idx];
                      if (next.length === 0) return;
                      onChange({ ...rule, weekdays: next.sort((a, b) => a - b) });
                    }}
                    style={chipStyle(activeDay)}
                  >
                    <Text style={{ fontSize: 12.5, color: activeDay ? colors.primary : colors.foreground }}>{label}</Text>
                  </Pressable>
                );
              })}
            </View>
            {rule.intervalWeeks > 1 && (
              <View style={{ gap: 4 }}>
                <Text style={{ fontSize: 11, color: colors.mutedForeground }}>锚点日期</Text>
                <DatePicker
                  value={rule.anchorDate ?? todayString()}
                  onChange={(v) => onChange({ ...rule, anchorDate: v || undefined })}
                />
              </View>
            )}
          </View>
        )}

        {rule.kind === 'monthly' && (
          <View style={{ gap: 10 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Text style={{ fontSize: 12, color: colors.mutedForeground }}>每月</Text>
              {timeRow}
            </View>
            <View style={{ gap: 5 }}>
              <Text style={{ fontSize: 11, color: colors.mutedForeground }}>日期（可多选）</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5 }}>
                {MONTHLY_DAY_OPTIONS.map((day) => {
                  const activeDay = rule.days.includes(day);
                  return (
                    <Pressable
                      key={String(day)}
                      onPress={() => toggleMonthDay(day)}
                      style={chipStyle(activeDay)}
                    >
                      <Text style={{ fontSize: 11.5, color: activeDay ? colors.primary : colors.foreground }}>
                        {day === 'last' ? '最后一天' : String(day)}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          </View>
        )}

        {rule.kind === 'yearly' && (
          <View style={{ gap: 10 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Text style={{ fontSize: 12, color: colors.mutedForeground }}>每年</Text>
              {timeRow}
            </View>
            <View style={{ gap: 5 }}>
              <Text style={{ fontSize: 11, color: colors.mutedForeground }}>月份（可多选）</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5 }}>
                {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => {
                  const activeMonth = rule.months.includes(m);
                  return (
                    <Pressable key={m} onPress={() => toggleYearMonth(m)} style={chipStyle(activeMonth)}>
                      <Text style={{ fontSize: 11.5, color: activeMonth ? colors.primary : colors.foreground }}>{m}月</Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
            <View style={{ gap: 5 }}>
              <Text style={{ fontSize: 11, color: colors.mutedForeground }}>日期（可多选）</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5 }}>
                {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => {
                  const activeDay = rule.days.includes(d);
                  return (
                    <Pressable key={d} onPress={() => toggleYearDay(d)} style={chipStyle(activeDay)}>
                      <Text style={{ fontSize: 11.5, color: activeDay ? colors.primary : colors.foreground }}>{d}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          </View>
        )}
      </View>

      <View style={{ gap: 6 }}>
        <Text style={{ fontSize: 11.5, color: colors.mutedForeground }}>节假日处理</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {HOLIDAY_POLICIES.map((policy) => {
            const activePolicy = holidayPolicy === policy;
            return (
              <Pressable key={policy} onPress={() => onHolidayPolicyChange(policy)} style={chipStyle(activePolicy)}>
                <Text style={{ fontSize: 12, color: activePolicy ? colors.primary : colors.foreground }}>
                  {HOLIDAY_POLICY_LABELS[policy]}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <Text variant="muted" style={{ fontSize: 11 }}>执行规则：{describeScheduleRule(rule)}</Text>
    </View>
  );
}

export default RecurringScheduleEditor;
