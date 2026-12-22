import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { useTheme } from '@/theme';
import { Text } from '@/components/ui/Text';
import { Btn, ErrorText } from '@/components/settings/shared';
import { fetchTasks, runTask, type TaskStatus } from '@/services/tasks';

function formatTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// 定时任务中心（管理员，轻量版）：任务列表、手动运行与最近一次结果
export function TaskCenterPanel() {
  const { colors } = useTheme();
  const [tasks, setTasks] = useState<TaskStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyKey, setBusyKey] = useState('');

  const load = (silent = false) => {
    if (!silent) setLoading(true);
    return fetchTasks()
      .then((list) => { setTasks(list); setError(''); })
      .catch((e: any) => setError(e?.message ?? '加载定时任务失败'))
      .finally(() => { setLoading(false); });
  };

  useEffect(() => {
    void load();
  }, []);

  const handleRun = async (key: string) => {
    setBusyKey(key);
    setError('');
    try {
      const exec = await runTask(key);
      if (exec?.status === 'FAILED') setError(`执行失败：${exec.error || '未知错误'}`);
      await load(true);
    } catch (e: any) {
      setError(e?.message ?? '执行失败');
    } finally {
      setBusyKey('');
    }
  };

  return (
    <View style={{ gap: 12 }}>
      <Text variant="muted" style={{ fontSize: 12 }}>
        服务端内置定时任务；可手动运行。
      </Text>
      <ErrorText msg={error} />
      {loading ? (
        <Text variant="muted" style={{ fontSize: 12.5, textAlign: 'center', paddingVertical: 12 }}>加载中...</Text>
      ) : tasks.length === 0 ? (
        <Text variant="muted" style={{ fontSize: 12.5, textAlign: 'center', paddingVertical: 16 }}>暂无定时任务</Text>
      ) : (
        <View style={{ gap: 10 }}>
          {tasks.map((task) => {
            const last = task.lastExecution;
            const busy = task.running || busyKey === task.key;
            return (
              <View
                key={task.key}
                style={{ borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.elevated, padding: 12, gap: 6 }}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Text style={{ fontSize: 13.5, fontWeight: '600', flex: 1 }}>{task.name}</Text>
                </View>
                {task.description ? (
                  <Text variant="muted" style={{ fontSize: 11.5 }}>{task.description}</Text>
                ) : null}
                <Text variant="muted" style={{ fontSize: 11 }}>
                  <Text style={{ fontSize: 11, fontFamily: 'monospace' }}>{task.cron}</Text>
                  {task.nextRunAt ? ` · 下次 ${formatTime(task.nextRunAt)}` : ''}
                </Text>
                {last ? (
                  <Text variant="muted" style={{ fontSize: 11 }}>
                    最近：{last.status === 'SUCCESS' ? '成功' : '失败'} · {formatTime(last.startedAt)}
                    {last.summary ? ` · ${last.summary}` : ''}
                    {last.error ? ` · ${last.error}` : ''}
                  </Text>
                ) : (
                  <Text variant="muted" style={{ fontSize: 11 }}>暂无执行记录</Text>
                )}
                <View style={{ marginTop: 2 }}>
                  <Btn
                    title={task.running ? '运行中...' : '立即运行'}
                    variant="secondary"
                    loading={busyKey === task.key}
                    disabled={busy || busyKey !== ''}
                    onPress={() => void handleRun(task.key)}
                  />
                </View>
              </View>
            );
          })}
        </View>
      )}
    </View>
  );
}
