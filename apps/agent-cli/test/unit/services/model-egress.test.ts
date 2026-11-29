import { describe, expect, it } from "vitest";
import { assertPublicModelURL, publicModelAddresses } from "../../../src/services/model-egress.js";

describe("模型出口 SSRF 边界", () => {
  it("拒绝回环、内网、metadata、保留、映射/转换 IPv6 及不安全 URL", () => {
    for (const value of ["https://127.1/v1", "https://2130706433/v1", "https://0x7f000001/v1", "https://10.0.0.1", "https://169.254.169.254",
      "https://100.100.100.200", "https://192.168.1.1", "https://[::1]", "https://[::ffff:127.0.0.1]", "https://[64:ff9b::7f00:1]",
      "https://[2002:7f00:1::]", "https://[fc00::1]", "https://[fe80::1]", "https://[2001:db8::1]", "https://localhost", "https://host.local",
      "https://user:secret@api.example", "http://api.example", "https://api.example?token=key", "https://api.example/#fragment"]) {
      expect(() => assertPublicModelURL(value), value).toThrowError(expect.objectContaining({ code: "MODEL_EGRESS_DENIED" }));
    }
    expect(assertPublicModelURL("https://api.openai.com/v1").origin).toBe("https://api.openai.com");
  });
  it("只接受全部公开的 DNS 答案，每次连接重新验证，禁止混合答案与 DNS 重绑定", async () => {
    const dns = async () => [{ address: "8.8.8.8", family: 4 }];
    await expect(publicModelAddresses("api.example", dns)).resolves.toEqual([{ address: "8.8.8.8", family: 4 }]);
    for (const answer of [[], [{ address: "127.0.0.1", family: 4 }], [{ address: "8.8.8.8", family: 4 }, { address: "::1", family: 6 }]]) {
      await expect(publicModelAddresses("api.example", async () => answer)).rejects.toMatchObject({ code: "MODEL_EGRESS_DENIED" });
    }
    let count = 0;
    const rebinding = async () => [{ address: ++count === 1 ? "8.8.8.8" : "169.254.169.254", family: 4 }];
    await publicModelAddresses("api.example", rebinding);
    await expect(publicModelAddresses("api.example", rebinding)).rejects.toMatchObject({ code: "MODEL_EGRESS_DENIED" });
  });
});
