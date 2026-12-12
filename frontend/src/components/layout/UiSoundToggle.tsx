import React, { useEffect } from 'react';
import { Button, Tooltip, theme } from 'antd';
import { MutedOutlined, SoundOutlined } from '@ant-design/icons';
import { installClickSound, useClickSoundStore } from '../../theme/clickSound';

/** Header toggle for the UI click tick. Also owns the app-wide click listener. */
export const UiSoundToggle: React.FC = () => {
  const { token } = theme.useToken();
  const enabled = useClickSoundStore((state) => state.enabled);
  const toggle = useClickSoundStore((state) => state.toggle);

  useEffect(() => installClickSound(), []);

  const Icon = enabled ? SoundOutlined : MutedOutlined;
  return (
    <Tooltip title={enabled ? 'Click Sound: On' : 'Click Sound: Off'}>
      <Button
        type="text"
        shape="circle"
        aria-label="Click sound"
        aria-pressed={enabled}
        onClick={toggle}
        icon={<Icon style={{ fontSize: 18, color: enabled ? token.colorPrimary : token.colorTextTertiary }} />}
      />
    </Tooltip>
  );
};

export default UiSoundToggle;
