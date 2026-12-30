import fs from 'node:fs';
import path from 'node:path';
import LoginClient, { type QuickLoginProfile } from './LoginClient';

export const dynamic = 'force-dynamic';

function getLocalQuickProfiles(): QuickLoginProfile[] {
  if (process.env.NODE_ENV !== 'development' || process.env.ENABLE_LOCAL_QUICK_LOGIN !== 'true') {
    return [];
  }
  try {
    const filePath = path.join(process.cwd(), 'local-quick-login.json');
    if (!fs.existsSync(filePath)) return [];
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export default function LoginPage() {
  const quickProfiles = getLocalQuickProfiles();
  return <LoginClient quickProfiles={quickProfiles} />;
}
