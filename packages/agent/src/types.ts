export interface AgentConfig {
  name?: string;
  defaultProvider?: string;
  defaultModel?: string;
  projectDir?: string;
  gitUrl?: string;
  gitBranch?: string;
  skillsFromGit?: string[];
}
