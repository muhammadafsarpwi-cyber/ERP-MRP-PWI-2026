import React from 'react';
import { Button, Result, Spin } from 'antd';
import { useNavigate } from 'react-router-dom';
import { usePermission } from '../../hooks/usePermission';

interface PermissionRouteProps {
  /** The page renders when the user holds ANY of these permissions. */
  permissions: string[];
  children: React.ReactNode;
}

/**
 * Route-level permission guard. Hiding a menu entry is not access control: a
 * user can still type the URL. This wrapper renders the page only when the
 * user holds one of the required permissions, and a clear 403 otherwise.
 * The backend still enforces the same permissions on every API call.
 */
const PermissionRoute: React.FC<PermissionRouteProps> = ({ permissions, children }) => {
  const { canAny, isLoaded } = usePermission();
  const navigate = useNavigate();

  if (!isLoaded) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', padding: 48 }}>
        <Spin />
      </div>
    );
  }

  if (!canAny(...permissions)) {
    return (
      <Result
        status="403"
        title="Access denied"
        subTitle="You do not have permission to open this page. Ask an administrator if you need access."
        extra={
          <Button type="primary" onClick={() => navigate('/dashboard')}>
            Back to dashboard
          </Button>
        }
      />
    );
  }

  return <>{children}</>;
};

export default PermissionRoute;
