import React from 'react';
import {
  Activity,
  Atom,
  Bell,
  BrainCircuit,
  Coins,
  Cpu,
  Database,
  Dna,
  Factory,
  FolderOpen,
  Gamepad2,
  GitBranch,
  Globe,
  LayoutGrid,
  Lock,
  MessageSquare,
  Microscope,
  Network,
  Radar,
  Search,
  Settings,
  Shield,
  Sparkles,
  Terminal,
  Workflow,
} from 'lucide-react';
import type { DesktopIconKey } from '../../lib/desktopRegistry';

export const DesktopAppIcon: React.FC<{
  icon: DesktopIconKey;
  className?: string;
}> = ({ icon, className = 'w-5 h-5' }) => {
  switch (icon) {
    case 'globe':
      return <Globe className={className} />;
    case 'git_branch':
      return <GitBranch className={className} />;
    case 'atom':
      return <Atom className={className} />;
    case 'microscope':
      return <Microscope className={className} />;
    case 'shield':
      return <Shield className={className} />;
    case 'brain':
      return <BrainCircuit className={className} />;
    case 'folder':
      return <FolderOpen className={className} />;
    case 'settings':
      return <Settings className={className} />;
    case 'grid':
      return <LayoutGrid className={className} />;
    case 'bell':
      return <Bell className={className} />;
    case 'search':
      return <Search className={className} />;
    case 'lock':
      return <Lock className={className} />;
    case 'network':
      return <Network className={className} />;
    case 'activity':
      return <Activity className={className} />;
    case 'cpu':
      return <Cpu className={className} />;
    case 'radar':
      return <Radar className={className} />;
    case 'workflow':
      return <Workflow className={className} />;
    case 'terminal':
      return <Terminal className={className} />;
    case 'gamepad':
      return <Gamepad2 className={className} />;
    case 'messages':
      return <MessageSquare className={className} />;
    case 'sparkles':
      return <Sparkles className={className} />;
    case 'database':
      return <Database className={className} />;
    case 'coins':
      return <Coins className={className} />;
    case 'dna':
      return <Dna className={className} />;
    case 'factory':
      return <Factory className={className} />;
  }
};
