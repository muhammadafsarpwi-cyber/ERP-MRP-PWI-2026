import React, { useId } from 'react';

interface Props {
  label: string;
  /** Receives the id that ties the control to its label. */
  children: (id: string) => React.ReactNode;
}

/** A micro-label above one control. Styled by companySettings.css. */
const SettingsField: React.FC<Props> = ({ label, children }) => {
  const id = useId();
  return (
    <div className="company-settings-input-group">
      <label className="company-settings-field-label" htmlFor={id}>{label}</label>
      {children(id)}
    </div>
  );
};

export default SettingsField;
