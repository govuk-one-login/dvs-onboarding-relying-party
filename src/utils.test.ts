import { APIGatewayProxyEvent } from "aws-lambda";
import { buildCurrentUrl, getClientSessionId, parseCookies } from "./utils.js";

describe("Utils tests", () => {
  it("should parse cookies from request headers", () => {
    const request = {
      headers: {
        cookie: "cookie1=test; cookie2=abc",
      },
    } as unknown as APIGatewayProxyEvent;

    const cookies = parseCookies(request);

    expect(cookies).toStrictEqual({
      cookie1: "test",
      cookie2: "abc",
    });
  });

  it("should build current URL from request headers", () => {
    process.env.DVS_BASE_URL = "https://localhost:5000";
    const request = {
      headers: {
        host: "localhost",
      },
      path: "/abc/def",
      queryStringParameters: {
        param1: "test",
        param2: "test",
      },
    } as unknown as APIGatewayProxyEvent;

    const currentUrl = buildCurrentUrl(request);

    expect(currentUrl).toStrictEqual(
      new URL("https://localhost:5000/abc/def?param1=test&param2=test")
    );
  });

  it("should fail to get client session id if session cookie does not exist", () => {
    const cookies = {} as Record<string, string>;

    expect(getClientSessionId(cookies)).toBeUndefined();
  });
  it("should fail to get client session id if session cookie exists but is incomplete", () => {
    const cookies = {
      gs: "test-session-id",
    };

    expect(getClientSessionId(cookies)).toBeUndefined();
  });
  it("should fail to get client session id if session cookie exists but client session id is empty", () => {
    const cookies = {
      gs: "test-session-id.",
    };

    expect(getClientSessionId(cookies)).toBeUndefined();
  });
  it("should get client session id from session cookie", () => {
    const cookies = {
      gs: "test-session-id.test-client-session-id",
    };

    expect(getClientSessionId(cookies)).toBe("test-client-session-id");
  });
});
