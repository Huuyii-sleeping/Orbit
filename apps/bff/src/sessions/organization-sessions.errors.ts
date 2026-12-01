/** 会话领域错误不透露隐藏资源的创建者、所属组织或执行配置。 */
export class OrganizationSessionError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string) { super(message); }
}
