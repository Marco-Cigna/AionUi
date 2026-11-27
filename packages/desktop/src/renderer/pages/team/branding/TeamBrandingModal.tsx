/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { Button, ColorPicker, Message, Modal, Upload } from '@arco-design/web-react';
import { Delete, Upload as UploadIcon } from '@icon-park/react';
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { TTeam } from '@/common/types/team/teamTypes';
import { fileToLogoDataUrl, LogoImageLoadError } from './logoImage';
import { normalizeHexColor, TEAM_COLOR_PRESETS, type TeamBranding } from './teamBranding';
import { TeamLogoView } from './TeamLogo';
import { useTeamBranding } from './useTeamBranding';

type TeamBrandingModalProps = {
  team: Pick<TTeam, 'id' | 'name' | 'assistants'> | null;
  visible: boolean;
  onClose: () => void;
};

const SectionTitle: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className='text-13px font-medium text-t-primary mb-8px'>{children}</div>
);

/** Edit a team's logo, team color and per-member colors. Changes apply on Save. */
const TeamBrandingModal: React.FC<TeamBrandingModalProps> = ({ team, visible, onClose }) => {
  const { t } = useTranslation();
  const { branding, setBranding } = useTeamBranding(team?.id);
  const [draft, setDraft] = useState<TeamBranding>(branding);
  const [loadingLogo, setLoadingLogo] = useState(false);

  // Start every open from the saved branding.
  useEffect(() => {
    if (visible) setDraft(branding);
  }, [visible, branding]);

  if (!team) return null;

  const handleLogo = async (file: File) => {
    setLoadingLogo(true);
    try {
      const logo = await fileToLogoDataUrl(file);
      setDraft((prev) => ({ ...prev, logo }));
    } catch (error) {
      const reason = error instanceof LogoImageLoadError ? error.reason : 'decode-failed';
      Message.error(
        reason === 'too-large'
          ? t('team.branding.logoTooLarge', 'Image is larger than 5 MB')
          : reason === 'not-image'
            ? t('team.branding.logoNotImage', 'Choose an image file')
            : t('team.branding.logoFailed', "Couldn't read that image")
      );
    } finally {
      setLoadingLogo(false);
    }
  };

  const setMemberColor = (slot_id: string, value: string | undefined) => {
    setDraft((prev) => {
      const member_colors = { ...prev.member_colors };
      if (value) member_colors[slot_id] = value;
      else delete member_colors[slot_id];
      return { ...prev, member_colors };
    });
  };

  const handleSave = () => {
    try {
      setBranding(draft);
      Message.success(t('team.branding.saved', 'Team style saved'));
      onClose();
    } catch {
      Message.error(t('team.branding.saveFailed', "Couldn't save — local storage is full"));
    }
  };

  const members = [...team.assistants].sort((a, b) => (a.role === 'leader' ? -1 : b.role === 'leader' ? 1 : 0));

  return (
    <Modal
      title={t('team.branding.title', 'Customize team')}
      visible={visible}
      onOk={handleSave}
      onCancel={onClose}
      okText={t('team.branding.save', 'Save')}
      cancelText={t('team.branding.cancel', 'Cancel')}
      style={{ borderRadius: '12px', width: 440 }}
      alignCenter
      unmountOnExit
      getPopupContainer={() => document.body}
    >
      <div className='flex flex-col gap-20px' data-testid='team-branding-modal'>
        <div
          className='flex items-center gap-10px p-10px rd-8px bg-fill-1'
          style={draft.color ? { borderInlineStart: `3px solid ${draft.color}` } : undefined}
        >
          <TeamLogoView branding={draft} size={32} testId='team-branding-preview' />
          <span className='text-15px font-medium text-t-primary truncate'>{team.name}</span>
        </div>

        <div>
          <SectionTitle>{t('team.branding.logo', 'Logo')}</SectionTitle>
          <div className='flex items-center gap-8px'>
            <Upload
              accept='image/*'
              showUploadList={false}
              autoUpload={false}
              onChange={(_, file) => {
                if (file.originFile) void handleLogo(file.originFile);
              }}
            >
              <Button size='small' loading={loadingLogo} icon={<UploadIcon theme='outline' size='14' />}>
                {draft.logo ? t('team.branding.replaceLogo', 'Replace') : t('team.branding.uploadLogo', 'Upload image')}
              </Button>
            </Upload>
            {draft.logo && (
              <Button
                size='small'
                type='text'
                icon={<Delete theme='outline' size='14' />}
                onClick={() => setDraft((prev) => ({ ...prev, logo: undefined }))}
              >
                {t('team.branding.removeLogo', 'Remove')}
              </Button>
            )}
          </div>
          <div className='mt-6px text-12px text-t-tertiary'>
            {t('team.branding.logoHint', 'Square images work best. Stored on this device only.')}
          </div>
        </div>

        <div>
          <SectionTitle>{t('team.branding.teamColor', 'Team color')}</SectionTitle>
          <div className='flex items-center gap-8px'>
            <ColorPicker
              value={draft.color ?? ''}
              format='hex'
              disabledAlpha
              showText
              showPreset
              presetColors={[...TEAM_COLOR_PRESETS]}
              onChange={(value) => {
                const color = normalizeHexColor(value);
                if (color) setDraft((prev) => ({ ...prev, color }));
              }}
            />
            {draft.color && (
              <Button size='small' type='text' onClick={() => setDraft((prev) => ({ ...prev, color: undefined }))}>
                {t('team.branding.useDefault', 'Use default')}
              </Button>
            )}
          </div>
          <div className='mt-6px text-12px text-t-tertiary'>
            {t('team.branding.teamColorHint', 'Used for the sidebar icon, the header and the leader’s messages.')}
          </div>
        </div>

        {members.length > 0 && (
          <div>
            <SectionTitle>{t('team.branding.memberColors', 'Member colors')}</SectionTitle>
            <div className='flex flex-col gap-8px max-h-220px overflow-y-auto'>
              {members.map((member) => {
                const override = draft.member_colors?.[member.slot_id];
                return (
                  <div
                    key={member.slot_id}
                    className='flex items-center gap-8px'
                    data-testid={`member-color-${member.slot_id}`}
                  >
                    <span className='flex-1 min-w-0 truncate text-13px text-t-primary'>
                      {member.assistant_name}
                      {member.role === 'leader' && (
                        <span className='ms-6px text-12px text-t-tertiary'>{t('team.branding.leader', 'Leader')}</span>
                      )}
                    </span>
                    <ColorPicker
                      size='mini'
                      value={override ?? ''}
                      format='hex'
                      disabledAlpha
                      showPreset
                      presetColors={[...TEAM_COLOR_PRESETS]}
                      onChange={(value) => setMemberColor(member.slot_id, normalizeHexColor(value))}
                    />
                    <span className='w-56px text-12px text-t-tertiary'>
                      {override ? (
                        <Button size='mini' type='text' onClick={() => setMemberColor(member.slot_id, undefined)}>
                          {t('team.branding.reset', 'Reset')}
                        </Button>
                      ) : (
                        t('team.branding.auto', 'Auto')
                      )}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
};

export default TeamBrandingModal;
