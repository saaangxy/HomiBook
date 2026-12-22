import { useEffect, useState } from 'react';
import { ActivityIndicator, TextInput, View } from 'react-native';
import { useTheme } from '@/theme';
import { Text } from '@/components/ui/Text';
import type { RecurringHolidayPolicy } from '@homibook/core';
import { previewRecurringScheduleApi } from '@/services/recurring';

interface Props {
  cron: string;
  holidayPolicy: RecurringHolidayPolicy;
  onChange: (cron: string) => void;
}

const FIELD_LABELS = ['分钟', '小时', '日', '月', '星期'];
const FIELD_PLACEHOLDERS = ['0', '9', '*', '*', '1-5'];

function formatPreviewTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// 通用 5 段 Cron 编辑器（移动端）：完整表达式 + 分字段编辑 + 最近 10 次执行时间
export function CronExpressionEditor({ cron, holidayPolicy, onChange }: Props) {
  const { colors } = useTheme();
  const inputStyle = {
    backgroundColor: colors.elevated,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 7,
    color: colors.foreground,
    fontSize: 12,
  } as const;

  const normalized = cron.trim().replace(/\s+/g, ' ');
  const parts = normalized.split(' ');
  const validShape = parts.length === 5 && parts.every((p) => p.length > 0);
  const fields = validShape ? parts : ['*', '*', '*', '*', '*'];

  const [times, setTimes] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');

  useEffect(() => {
    if (!validShape) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      setLoading(true);
      setPreviewError('');
      previewRecurringScheduleApi({ cron: normalized, holidayPolicy })
        .then((res) => {
          if (!cancelled) setTimes(res.times ?? []);
        })
        .catch((e: any) => {
          if (!cancelled) {
            setTimes([]);
            setPreviewError(e?.message ?? 'Cron 表达式无效');
          }
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [normalized, holidayPolicy, validShape]);

  const updateField = (index: number, value: string) => {
    const next = [...fields];
    next[index] = value;
    onChange(next.join(' '));
  };

  return (
    <View style={{ gap: 10 }}>
      <View style={{ gap: 5 }}>
        <Text style={{ fontSize: 12, fontWeight: '500' }}>完整 Cron 表达式</Text>
        <TextInput
          value={cron}
          onChangeText={onChange}
          placeholder="*/5 * * * *"
          placeholderTextColor={colors.mutedForeground}
          autoCapitalize="none"
          autoCorrect={false}
          style={[inputStyle, { fontFamily: 'monospace', fontSize: 13 }]}
        />
        <Text variant="muted" style={{ fontSize: 10.5 }}>
          5 段：分 时 日 月 周；* 任意、5,10 列表、1-5 范围、*/5 步进；周 0=周日…6=周六
        </Text>
      </View>

      <View style={{ gap: 5 }}>
        <Text style={{ fontSize: 12, fontWeight: '500' }}>按字段编辑</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {FIELD_LABELS.map((label, i) => (
            <View key={label} style={{ width: 60, gap: 3 }}>
              <Text variant="muted" style={{ fontSize: 10.5, textAlign: 'center' }}>{label}</Text>
              <TextInput
                value={fields[i] ?? '*'}
                onChangeText={(v) => updateField(i, v)}
                placeholder={FIELD_PLACEHOLDERS[i]}
                placeholderTextColor={colors.mutedForeground}
                autoCapitalize="none"
                autoCorrect={false}
                style={[inputStyle, { textAlign: 'center', fontFamily: 'monospace', paddingHorizontal: 4 }]}
              />
            </View>
          ))}
        </View>
      </View>

      {!validShape ? (
        <Text style={{ fontSize: 11.5, color: colors.expense }}>Cron 表达式格式无效，需要 5 段（分 时 日 月 周）</Text>
      ) : null}

      <View style={{ borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.elevated, padding: 10, gap: 6 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Text style={{ fontSize: 12, fontWeight: '600' }}>最近 10 次执行时间</Text>
          {loading ? <ActivityIndicator size="small" color={colors.mutedForeground} /> : null}
        </View>
        {!validShape ? (
          <Text variant="muted" style={{ fontSize: 11 }}>输入合法的 Cron 表达式后展示</Text>
        ) : previewError ? (
          <Text style={{ fontSize: 11, color: colors.expense }}>{previewError}</Text>
        ) : times.length === 0 ? (
          <Text variant="muted" style={{ fontSize: 11 }}>{loading ? '计算中...' : '暂无执行时间'}</Text>
        ) : (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
            {times.map((iso, idx) => (
              <View key={`${iso}-${idx}`} style={{ width: '50%', flexDirection: 'row', gap: 4, paddingVertical: 2 }}>
                <Text variant="muted" style={{ fontSize: 11 }}>{idx + 1}.</Text>
                <Text style={{ fontSize: 11, fontVariant: ['tabular-nums'] }}>{formatPreviewTime(iso)}</Text>
              </View>
            ))}
          </View>
        )}
      </View>
    </View>
  );
}

export default CronExpressionEditor;
