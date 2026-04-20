/**
 * Queue definitions and message types
 */

export enum QueueName {
  EMAIL = 'email',
}

export enum EmailType {
  PASSWORD_RESET = 'password_reset',
  WORKSPACE_INVITATION = 'workspace_invitation',
}

// Email queue message types
export interface PasswordResetEmail {
  type: EmailType.PASSWORD_RESET;
  to: string;
  token: string;
}

export interface WorkspaceInvitationEmail {
  type: EmailType.WORKSPACE_INVITATION;
  to: string;
  workspaceName: string;
  invitedBy: string;
  workspaceId: string;
}

export type EmailMessage = PasswordResetEmail | WorkspaceInvitationEmail;

export interface QueueMessage<T = unknown> {
  queue: QueueName;
  payload: T;
}
