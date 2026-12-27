import React, { createContext } from 'react';
import {
  useDevEnvironmentState,
  type UseDevEnvironmentResult,
} from '../hooks/useDevEnvironment';

export const DevEnvironmentContext = createContext<UseDevEnvironmentResult | null>(null);

export const DevEnvironmentProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const value = useDevEnvironmentState();
  return (
    <DevEnvironmentContext.Provider value={value}>
      {children}
    </DevEnvironmentContext.Provider>
  );
};
