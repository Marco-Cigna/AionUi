/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { Button, Input, InputNumber, Message, Modal, Select, Switch, Tabs } from '@arco-design/web-react';
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  TeamIdleNotifyPolicy,
  TeamTaskKind,
  TTeamEfficiencySettings,
  TTeamRoleTemplate,
  TUpdateTeamEfficiencySettings,
} from '@/common/types/team/teamTypes';
import {
  ALL_TASK_KINDS,
  DEFAULT_ROLE_TEMPLATES,
  suggestMaxWorkers,
  TEMPLATE_MODEL_PROVIDERS,
  templateModelKey,
  type TemplateModelProvider,
} from './teamPresets';

const MODEL_PLACEHOLDERS: Record<TemplateModelProvider, string> = {
  '': 'e.g. sonnet',
  claude: 'e.g. sonnet',
  codex: 'e.g. gpt-6.2-sol',
  antigravity: 'e.g. gemini-4-neon-medium',
};

type Props = {
  visible: boolean;
  settings: TTeamEfficiencySettings;
  onClose: () => void;
  onSave: (patch: TUpdateTeamEfficiencySettings) => Promise<TTeamEfficiencySettings>;
};

const TeamSettingsModal: React.FC<Props> = ({ visible, settings, onClose, onSave }) => {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<TTeamEfficiencySettings>(settings);
  const [selectedKind, setSelectedKind] = useState<TeamTaskKind>('implement');
  const [modelProvider, setModelProvider] = useState<TemplateModelProvider>('claude');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (visible) {
      setDraft({
        ...settings,
        role_templates: settings.role_templates.length > 0 ? settings.role_templates : DEFAULT_ROLE_TEMPLATES,
      });
    }
  }, [settings, visible]);

  const currentTemplate: TTeamRoleTemplate =
    draft.role_templates.find((tpl) => tpl.kind === selectedKind) ??
    DEFAULT_ROLE_TEMPLATES.find((tpl) => tpl.kind === selectedKind)!;

  const updateCurrentTemplate = (patch: Partial<TTeamRoleTemplate>) => {
    setDraft((prev) => {
      const exists = prev.role_templates.some((tpl) => tpl.kind === selectedKind);
      const nextList = exists
        ? prev.role_templates.map((tpl) => (tpl.kind === selectedKind ? { ...tpl, ...patch } : tpl))
        : [...prev.role_templates, { ...currentTemplate, ...patch }];
      return { ...prev, role_templates: nextList };
    });
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSave({
        idle_notify: draft.idle_notify,
        team_settled_wake: draft.team_settled_wake,
        background_batch_window_ms: draft.background_batch_window_ms,
        wake_diff_enabled: draft.wake_diff_enabled,
        delivery_retry_backoff_ms: draft.delivery_retry_backoff_ms,
        task_scoped_sessions: draft.task_scoped_sessions,
        context_budget_percent: draft.context_budget_percent,
        context_budget_max_tokens: draft.context_budget_max_tokens,
        auto_rotate_on_budget: draft.auto_rotate_on_budget,
        auto_dispatch: draft.auto_dispatch,
        max_workers: draft.max_workers,
        worker_idle_timeout_secs: draft.worker_idle_timeout_secs,
        lead_only_chat: draft.lead_only_chat,
        auto_pause_at_limit_percent: draft.auto_pause_at_limit_percent ?? null,
        fallback_lead_backend: draft.fallback_lead_backend ?? null,
        fallback_lead_model: draft.fallback_lead_model ?? null,
        role_templates: draft.role_templates,
      });
      Message.success(t('team.efficiency.settings.saved', { defaultValue: 'Team settings saved' }));
      onClose();
    } catch (error) {
      Message.error(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  const suggestedWorkers = suggestMaxWorkers();

  return (
    <Modal
      visible={visible}
      onCancel={onClose}
      onOk={() => void handleSave()}
      confirmLoading={saving}
      okText={t('common.save', { defaultValue: 'Save' })}
      cancelText={t('common.cancel', { defaultValue: 'Cancel' })}
      style={{ width: 640, maxWidth: '94vw' }}
      title={t('team.efficiency.settings.title', { defaultValue: 'Team Efficiency & Orchestration Settings' })}
    >
      <Tabs defaultActiveTab='efficiency'>
        <Tabs.TabPane
          key='efficiency'
          title={t('team.efficiency.settings.tabEfficiency', { defaultValue: 'Efficiency & Pool' })}
        >
          <div className='flex flex-col gap-12px py-8px max-h-60vh overflow-y-auto pr-4px'>
            <div className='flex items-center justify-between gap-12px'>
              <div>
                <div className='font-500 text-13px text-t-primary'>
                  {t('team.efficiency.settings.idleNotify', { defaultValue: 'Idle notification policy' })}
                </div>
                <div className='text-12px text-t-secondary'>
                  {t('team.efficiency.settings.idleNotifyHint', {
                    defaultValue: 'Passive avoids waking Lead with empty idle chimes.',
                  })}
                </div>
              </div>
              <Select
                style={{ width: 170 }}
                value={draft.idle_notify}
                onChange={(val: TeamIdleNotifyPolicy) => setDraft((p) => ({ ...p, idle_notify: val }))}
              >
                <Select.Option value='passive'>Passive (recommended)</Select.Option>
                <Select.Option value='on_silence'>On silence</Select.Option>
                <Select.Option value='always'>Always (legacy)</Select.Option>
              </Select>
            </div>

            <div className='flex items-center justify-between gap-12px'>
              <div>
                <div className='font-500 text-13px text-t-primary'>
                  {t('team.efficiency.settings.leadOnlyChat', { defaultValue: 'Lead-only chat mode' })}
                </div>
                <div className='text-12px text-t-secondary'>
                  {t('team.efficiency.settings.leadOnlyChatHint', {
                    defaultValue: 'Make worker sessions read-only so all steering goes through the Lead.',
                  })}
                </div>
              </div>
              <Switch
                checked={draft.lead_only_chat}
                onChange={(checked) => setDraft((p) => ({ ...p, lead_only_chat: checked }))}
              />
            </div>

            <div className='flex items-center justify-between gap-12px'>
              <div>
                <div className='font-500 text-13px text-t-primary'>
                  {t('team.efficiency.settings.autoDispatch', { defaultValue: 'DAG auto-dispatch' })}
                </div>
                <div className='text-12px text-t-secondary'>
                  {t('team.efficiency.settings.autoDispatchHint', {
                    defaultValue: 'Automatically assign unblocked ready tasks to free workers without waking Lead.',
                  })}
                </div>
              </div>
              <Switch
                checked={draft.auto_dispatch}
                onChange={(checked) => setDraft((p) => ({ ...p, auto_dispatch: checked }))}
              />
            </div>

            <div className='flex items-center justify-between gap-12px'>
              <div>
                <div className='font-500 text-13px text-t-primary'>
                  {t('team.efficiency.settings.taskScopedSessions', { defaultValue: 'Task-scoped worker sessions' })}
                </div>
                <div className='text-12px text-t-secondary'>
                  {t('team.efficiency.settings.taskScopedSessionsHint', {
                    defaultValue: 'Start a clean backend context when a worker switches to a different task.',
                  })}
                </div>
              </div>
              <Switch
                checked={draft.task_scoped_sessions}
                onChange={(checked) => setDraft((p) => ({ ...p, task_scoped_sessions: checked }))}
              />
            </div>

            <div className='flex items-center justify-between gap-12px'>
              <div>
                <div className='font-500 text-13px text-t-primary'>
                  {t('team.efficiency.settings.wakeDiffs', { defaultValue: 'Wake task-board diffs & settled wake' })}
                </div>
                <div className='text-12px text-t-secondary'>
                  {t('team.efficiency.settings.wakeDiffsHint', {
                    defaultValue: 'Send only board changes after initial wake and coalesce settled-team notifications.',
                  })}
                </div>
              </div>
              <div className='flex items-center gap-8px'>
                <Switch
                  checked={draft.wake_diff_enabled}
                  onChange={(checked) => setDraft((p) => ({ ...p, wake_diff_enabled: checked }))}
                />
                <Switch
                  checked={draft.team_settled_wake}
                  onChange={(checked) => setDraft((p) => ({ ...p, team_settled_wake: checked }))}
                />
              </div>
            </div>

            <div className='grid grid-cols-2 gap-12px pt-4px border-t border-solid border-arco-2'>
              <div>
                <div className='text-12px text-t-secondary mb-4px'>
                  {t('team.efficiency.settings.maxWorkers', {
                    defaultValue: `Max concurrent workers (suggested: ${suggestedWorkers})`,
                    suggested: suggestedWorkers,
                  })}
                </div>
                <InputNumber
                  min={1}
                  max={16}
                  value={draft.max_workers}
                  onChange={(val) => setDraft((p) => ({ ...p, max_workers: Number(val) || 1 }))}
                />
              </div>
              <div>
                <div className='text-12px text-t-secondary mb-4px'>
                  {t('team.efficiency.settings.idleSleepSecs', { defaultValue: 'Worker idle sleep (seconds, 0=off)' })}
                </div>
                <InputNumber
                  min={0}
                  max={7200}
                  step={60}
                  value={draft.worker_idle_timeout_secs}
                  onChange={(val) => setDraft((p) => ({ ...p, worker_idle_timeout_secs: Number(val) || 0 }))}
                />
              </div>
              <div>
                <div className='text-12px text-t-secondary mb-4px'>
                  {t('team.efficiency.settings.contextBudgetPct', { defaultValue: 'Auto-handoff budget (% window)' })}
                </div>
                <InputNumber
                  min={10}
                  max={95}
                  value={draft.context_budget_percent}
                  onChange={(val) => setDraft((p) => ({ ...p, context_budget_percent: Number(val) || 60 }))}
                />
              </div>
              <div>
                <div className='text-12px text-t-secondary mb-4px'>
                  {t('team.efficiency.settings.contextBudgetMax', { defaultValue: 'Hard context ceiling (tokens)' })}
                </div>
                <InputNumber
                  min={0}
                  max={1_000_000}
                  step={10_000}
                  value={draft.context_budget_max_tokens}
                  onChange={(val) => setDraft((p) => ({ ...p, context_budget_max_tokens: Number(val) || 0 }))}
                />
              </div>
              <div>
                <div className='text-12px text-t-secondary mb-4px'>
                  {t('team.efficiency.settings.batchWindowMs', { defaultValue: 'Background coalesce window (ms)' })}
                </div>
                <InputNumber
                  min={0}
                  max={30_000}
                  step={500}
                  value={draft.background_batch_window_ms}
                  onChange={(val) => setDraft((p) => ({ ...p, background_batch_window_ms: Number(val) || 0 }))}
                />
              </div>
              <div>
                <div className='text-12px text-t-secondary mb-4px'>
                  {t('team.efficiency.settings.autoPauseLimit', {
                    defaultValue: 'Auto-pause at plan limit % (optional)',
                  })}
                </div>
                <InputNumber
                  min={50}
                  max={99}
                  placeholder='Off'
                  value={draft.auto_pause_at_limit_percent ?? undefined}
                  onChange={(val) =>
                    setDraft((p) => ({
                      ...p,
                      auto_pause_at_limit_percent: val == null ? null : Number(val),
                    }))
                  }
                />
              </div>
              <div>
                <div className='text-12px text-t-secondary mb-4px'>
                  {t('team.efficiency.settings.fallbackLeadBackend', { defaultValue: 'Fallback Lead provider' })}
                </div>
                <Select
                  allowClear
                  placeholder='None'
                  value={draft.fallback_lead_backend ?? undefined}
                  onChange={(val: string | undefined) =>
                    setDraft((p) => ({ ...p, fallback_lead_backend: val ?? null }))
                  }
                >
                  <Select.Option value='claude'>Claude</Select.Option>
                  <Select.Option value='codex'>Codex</Select.Option>
                  <Select.Option value='antigravity'>Antigravity</Select.Option>
                </Select>
              </div>
              <div>
                <div className='text-12px text-t-secondary mb-4px'>
                  {t('team.efficiency.settings.fallbackLeadModel', { defaultValue: 'Fallback Lead model' })}
                </div>
                <Input
                  placeholder='e.g. gpt-5.3-codex'
                  value={draft.fallback_lead_model ?? ''}
                  onChange={(val) => setDraft((p) => ({ ...p, fallback_lead_model: val || null }))}
                />
              </div>
            </div>
          </div>
        </Tabs.TabPane>

        <Tabs.TabPane
          key='templates'
          title={t('team.efficiency.settings.tabTemplates', { defaultValue: 'Role Templates' })}
        >
          <div className='flex flex-col gap-10px py-8px max-h-60vh overflow-y-auto pr-4px'>
            <div className='flex items-center justify-between gap-8px'>
              <Select
                style={{ width: 200 }}
                value={selectedKind}
                onChange={(val: TeamTaskKind) => setSelectedKind(val)}
              >
                {ALL_TASK_KINDS.map((kind) => (
                  <Select.Option key={kind} value={kind}>
                    {kind}
                  </Select.Option>
                ))}
              </Select>
              <Button size='mini' onClick={() => setDraft((p) => ({ ...p, role_templates: DEFAULT_ROLE_TEMPLATES }))}>
                {t('team.efficiency.settings.resetTemplates', { defaultValue: 'Load defaults' })}
              </Button>
            </div>

            <div className='grid grid-cols-2 gap-10px'>
              <div>
                <div className='text-12px text-t-secondary mb-4px'>
                  {t('team.efficiency.settings.templateName', { defaultValue: 'Role display name' })}
                </div>
                <Input value={currentTemplate.name} onChange={(val) => updateCurrentTemplate({ name: val })} />
              </div>
              <div>
                <div className='text-12px text-t-secondary mb-4px'>
                  {t('team.efficiency.settings.reasoningEffort', {
                    defaultValue: 'Reasoning effort (applied on auto-dispatch)',
                  })}
                </div>
                <Select
                  value={currentTemplate.reasoning_effort ?? 'medium'}
                  onChange={(val: string) => updateCurrentTemplate({ reasoning_effort: val })}
                >
                  <Select.Option value='low'>low</Select.Option>
                  <Select.Option value='medium'>medium</Select.Option>
                  <Select.Option value='high'>high</Select.Option>
                </Select>
              </div>
            </div>

            <div>
              <div className='text-12px text-t-secondary mb-4px'>
                {t('team.efficiency.settings.templatePrompt', { defaultValue: 'Role prompt' })}
              </div>
              <Input.TextArea
                autoSize={{ minRows: 2, maxRows: 4 }}
                value={currentTemplate.prompt}
                onChange={(val) => updateCurrentTemplate({ prompt: val })}
              />
            </div>

            <div>
              <div className='text-12px text-t-secondary mb-4px'>
                {t('team.efficiency.settings.templateRules', { defaultValue: 'Role rules' })}
              </div>
              <Input.TextArea
                autoSize={{ minRows: 2, maxRows: 3 }}
                value={currentTemplate.rules}
                onChange={(val) => updateCurrentTemplate({ rules: val })}
              />
            </div>

            <div>
              <div className='text-12px text-t-secondary mb-4px'>
                {t('team.efficiency.settings.mcpAllowlist', { defaultValue: 'Allowed MCP servers (comma-separated)' })}
              </div>
              <Input
                value={currentTemplate.mcp_allowlist.join(', ')}
                onChange={(val) =>
                  updateCurrentTemplate({
                    mcp_allowlist: val
                      .split(',')
                      .map((s) => s.trim())
                      .filter(Boolean),
                  })
                }
              />
            </div>

            <div className='flex items-center justify-between gap-8px pt-4px border-t border-solid border-arco-2'>
              <div className='text-12px text-t-secondary'>
                {t('team.efficiency.settings.templateModelsFor', {
                  defaultValue: 'Models for workers running on',
                })}
              </div>
              <Select
                style={{ width: 170 }}
                value={modelProvider}
                onChange={(val: TemplateModelProvider) => setModelProvider(val)}
              >
                {TEMPLATE_MODEL_PROVIDERS.map((provider) => (
                  <Select.Option key={provider.value || 'all'} value={provider.value}>
                    {provider.label}
                  </Select.Option>
                ))}
              </Select>
            </div>
            <div className='text-12px text-t-secondary'>
              {t('team.efficiency.settings.templateModelsHint', {
                defaultValue:
                  'Agent-specific models win. An "All agents" model is used only if the worker\'s agent offers it. Leave blank to keep the worker\'s own model.',
              })}
            </div>

            <div className='grid grid-cols-3 gap-8px'>
              {(['mechanical', 'standard', 'complex'] as const).map((cls) => {
                const key = templateModelKey(modelProvider, cls);
                return (
                  <div key={key}>
                    <div className='text-12px text-t-secondary mb-4px capitalize'>{cls} model</div>
                    <Input
                      allowClear
                      placeholder={MODEL_PLACEHOLDERS[modelProvider]}
                      value={currentTemplate.models_by_class[key] ?? ''}
                      onChange={(val) => {
                        const next = { ...currentTemplate.models_by_class };
                        if (val.trim()) next[key] = val;
                        else delete next[key];
                        updateCurrentTemplate({ models_by_class: next });
                      }}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        </Tabs.TabPane>
      </Tabs>
    </Modal>
  );
};

export default TeamSettingsModal;
