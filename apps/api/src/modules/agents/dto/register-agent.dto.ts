import {
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
} from 'class-validator';
import type { AgentArchitecture, AgentPlatform } from '@luxray/shared';

const PLATFORMS: readonly (AgentPlatform | string)[] = ['darwin', 'linux', 'win32', 'unknown'];
const ARCHITECTURES: readonly (AgentArchitecture | string)[] = [
  'x64',
  'arm64',
  'ia32',
  'arm',
  'unknown',
];

/**
 * Body accepted by `POST /v1/workspaces/:workspaceId/agents/register`.
 * The workspace id is taken from the path only; it is deliberately not part of
 * the body so a caller cannot register into a different workspace.
 */
export class RegisterAgentBodyDto {
  @IsString()
  @Length(1, 100)
  public name!: string;

  @IsIn(PLATFORMS as string[])
  public platform!: string;

  @IsIn(ARCHITECTURES as string[])
  public arch!: string;

  @IsString()
  @Matches(/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/, {
    message: 'version must be a semver-like value such as 0.1.0',
  })
  @MaxLength(32)
  public version!: string;

  @IsOptional()
  @IsObject()
  public metadata?: Record<string, unknown>;
}
