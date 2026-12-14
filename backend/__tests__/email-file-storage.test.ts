import { shouldStoreEmailFiles } from "../src/utils/email-file-storage";

describe("shouldStoreEmailFiles", () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalStoreFlag = process.env.STORE_EMAIL_FILES;

  afterEach(() => {
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;

    if (originalStoreFlag === undefined) delete process.env.STORE_EMAIL_FILES;
    else process.env.STORE_EMAIL_FILES = originalStoreFlag;
  });

  it("keeps file snapshots in development", () => {
    process.env.NODE_ENV = "development";
    delete process.env.STORE_EMAIL_FILES;
    expect(shouldStoreEmailFiles()).toBe(true);
  });

  it("disables file snapshots in production", () => {
    process.env.NODE_ENV = "production";
    delete process.env.STORE_EMAIL_FILES;
    expect(shouldStoreEmailFiles()).toBe(false);
  });

  it("allows an explicit override", () => {
    process.env.NODE_ENV = "production";
    process.env.STORE_EMAIL_FILES = "true";
    expect(shouldStoreEmailFiles()).toBe(true);

    process.env.NODE_ENV = "development";
    process.env.STORE_EMAIL_FILES = "false";
    expect(shouldStoreEmailFiles()).toBe(false);
  });
});
