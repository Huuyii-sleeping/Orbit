/** SaaS 只接受说明型 UTF-8 文本包；此契约不授予脚本、文件或网络执行权限。 */
export type OrganizationTextSkillPackage = { files: Array<{ path: string; content: string }> };

/** 固定技能版本摘要；reference 为服务端生成的命名空间引用，不能用本机 skill ID 替代。 */
export type OrganizationSkillVersion = {
  reference: string; scope: "organization" | "public"; skillId: string; name: string; version: string;
  packageSha256: string; bytes: number; published: boolean; createdBy: string; createdAt: number; publishedAt?: number;
};
