using System.Buffers;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;

namespace Keepsake;

internal sealed class ServerConnection : IDisposable
{
    private const int MaxBytes = 8 * 1024 * 1024;
    private const string Changes = "/api/v1/vault/items?cursor=";
    private const string Devices = "/api/v1/devices/";
    private const string Attachments = "/api/v1/vault/attachments/";
    private const string SharedVaults = "/api/v1/shared-vaults/";
    private const string Users = "/api/v1/users/";
    private static readonly SearchValues<char> LowerHex = SearchValues.Create("0123456789abcdef");
    private static readonly SearchValues<char> UsernameChars = SearchValues.Create("abcdefghijklmnopqrstuvwxyz0123456789._-@");
    private readonly bool _allowLoopback;
    private readonly HttpClient _client;
    private readonly SocketsHttpHandler _handler;

    internal ServerConnection(bool allowLoopback)
    {
        _allowLoopback = allowLoopback;
        _handler = new SocketsHttpHandler
        {
            AllowAutoRedirect = false,
            UseCookies = false,
            ConnectTimeout = TimeSpan.FromSeconds(10),
            PooledConnectionLifetime = TimeSpan.FromMinutes(5),
            MaxConnectionsPerServer = 4,
        };
        _client = new HttpClient(_handler, disposeHandler: false)
        {
            Timeout = TimeSpan.FromSeconds(30),
            MaxResponseContentBufferSize = MaxBytes,
        };
    }

    private static bool IsPage(string path) =>
        path.StartsWith(Changes, StringComparison.Ordinal) && path.Length > Changes.Length &&
        path.Length <= Changes.Length + 20 && path[Changes.Length..].All(char.IsAsciiDigit);

    private static bool IsHex32(ReadOnlySpan<char> value) =>
        value.Length == 32 && value.IndexOfAnyExcept(LowerHex) < 0;

    private static bool IsDevice(string path) =>
        path.StartsWith(Devices, StringComparison.Ordinal) && IsHex32(path.AsSpan(Devices.Length));

    private static bool IsAttachmentDelete(string path) =>
        path.StartsWith(Attachments, StringComparison.Ordinal) && IsHex32(path.AsSpan(Attachments.Length));

    private static bool IsAttachmentChunksPut(string path)
    {
        if (!path.StartsWith(Attachments, StringComparison.Ordinal) || !path.EndsWith("/chunks", StringComparison.Ordinal))
        {
            return false;
        }

        ReadOnlySpan<char> id = path.AsSpan(Attachments.Length, path.Length - Attachments.Length - "/chunks".Length);
        return IsHex32(id);
    }

    private static bool IsAttachmentChunksGet(string path)
    {
        int queryIndex = path.IndexOf('?', StringComparison.Ordinal);
        string basePath = queryIndex < 0 ? path : path[..queryIndex];
        if (!IsAttachmentChunksPut(basePath))
        {
            return false;
        }

        if (queryIndex < 0)
        {
            return true;
        }

        string query = path[(queryIndex + 1)..];
        return query.Length <= 48 && query.All(ch => char.IsAsciiDigit(ch) || ch is 's' or 't' or 'a' or 'r' or 'c' or 'o' or 'u' or 'n' or '=' or '&');
    }

    private static bool IsUserKeysGet(string path)
    {
        if (!path.StartsWith(Users, StringComparison.Ordinal) || !path.EndsWith("/keys", StringComparison.Ordinal))
        {
            return false;
        }

        ReadOnlySpan<char> username = path.AsSpan(Users.Length, path.Length - Users.Length - "/keys".Length);
        return username.Length is >= 1 and <= 64 && username.IndexOfAnyExcept(UsernameChars) < 0;
    }

    private static bool IsSharedVaultExact(string path) =>
        path.StartsWith(SharedVaults, StringComparison.Ordinal) && IsHex32(path.AsSpan(SharedVaults.Length));

    private static bool IsSharedVaultSuffix(string path, string suffix)
    {
        if (!path.StartsWith(SharedVaults, StringComparison.Ordinal) || !path.EndsWith(suffix, StringComparison.Ordinal))
        {
            return false;
        }

        ReadOnlySpan<char> id = path.AsSpan(SharedVaults.Length, path.Length - SharedVaults.Length - suffix.Length);
        return IsHex32(id);
    }

    private static bool IsSharedChangesGet(string path)
    {
        int queryIndex = path.IndexOf("?cursor=", StringComparison.Ordinal);
        if (queryIndex < 0 || !IsSharedVaultSuffix(path[..queryIndex], "/items"))
        {
            return false;
        }

        string cursor = path[(queryIndex + "?cursor=".Length)..];
        return cursor.Length is >= 1 and <= 20 && cursor.All(char.IsAsciiDigit);
    }

    private static bool IsPublicAuthRoute(HttpMethod method, string path) =>
        method == HttpMethod.Post && path is "/api/v1/login/start" or "/api/v1/login/finish" or "/api/v1/register/start" or "/api/v1/register/finish";

    private static HttpMethod MethodFor(string method, string path) => (method, path) switch
    {
        ("POST", "/api/v1/login/start" or "/api/v1/login/finish" or "/api/v1/register/start" or "/api/v1/register/finish" or
            "/api/v1/account/password/start" or "/api/v1/account/password/finish" or "/api/v1/account/webdav" or
            "/api/v1/vault/rotate" or "/api/v1/shared-vaults") => HttpMethod.Post,
        ("POST", _) when IsSharedVaultSuffix(path, "/members") || IsSharedVaultSuffix(path, "/rotate") => HttpMethod.Post,
        ("GET", "/api/v1/devices" or "/api/v1/vault" or "/api/v1/account/keys" or "/api/v1/account/webdav" or
            "/api/v1/vault/kdbx" or "/api/v1/shared-vaults") => HttpMethod.Get,
        ("GET", _) when IsPage(path) || IsAttachmentChunksGet(path) || IsUserKeysGet(path) || IsSharedChangesGet(path) => HttpMethod.Get,
        ("PUT", "/api/v1/vault" or "/api/v1/vault/items" or "/api/v1/account/keys" or "/api/v1/vault/kdbx") => HttpMethod.Put,
        ("PUT", _) when IsAttachmentChunksPut(path) || IsSharedVaultSuffix(path, "/items") => HttpMethod.Put,
        ("DELETE", "/api/v1/account/webdav") => HttpMethod.Delete,
        ("DELETE", _) when IsDevice(path) || IsAttachmentDelete(path) || IsSharedVaultExact(path) => HttpMethod.Delete,
        _ => throw new InvalidDataException("Unknown server request."),
    };

    internal static Uri WebAddress(string address)
    {
        return !Uri.TryCreate(address, UriKind.Absolute, out Uri? uri) ||
            uri.Scheme is not ("https" or "http") || uri.Host.Length == 0 || uri.UserInfo.Length != 0 ||
            address.Any(char.IsControl) || address.Contains('\\', StringComparison.Ordinal)
            ? throw new InvalidDataException("Check the web address.")
            : uri;
    }

    internal async Task<object> SendAsync(JsonElement call, CancellationToken cancellationToken)
    {
        Uri origin = WebAddress(call.Text("server", 2048));
        if (!string.Equals(origin.PathAndQuery, "/", StringComparison.Ordinal) || origin.Fragment.Length != 0 ||
            (!string.Equals(origin.Scheme, Uri.UriSchemeHttps, StringComparison.Ordinal) && !(_allowLoopback && string.Equals(origin.Host, "127.0.0.1", StringComparison.Ordinal))))
        {
            throw new InvalidDataException("Only HTTPS servers are supported.");
        }

        string path = call.Text("path", 128);
        HttpMethod method = MethodFor(call.Text("method", 6), path);
        using var request = new HttpRequestMessage(method, new Uri(origin, path));
        if (!IsPublicAuthRoute(method, path))
        {
            string signature = call.Text("authorization", 256);
            if (!signature.StartsWith("Keepsake ", StringComparison.Ordinal) || signature.Any(char.IsControl))
            {
                throw new InvalidDataException("Invalid authorization header.");
            }

            request.Headers.Authorization = new AuthenticationHeaderValue("Keepsake", signature["Keepsake ".Length..]);
        }

        if (method == HttpMethod.Put || method == HttpMethod.Post)
        {
            string body = call.Text("body", MaxBytes);
            if (Encoding.UTF8.GetByteCount(body) > MaxBytes)
            {
                throw new InvalidDataException("The request is too large.");
            }

            request.Content = new StringContent(body, Encoding.UTF8, "application/json");
        }

        using HttpResponseMessage response = await _client.SendAsync(request, cancellationToken);
        string text = await response.Content.ReadAsStringAsync(cancellationToken);
        return new { status = (int)response.StatusCode, text };
    }

    public void Dispose()
    {
        _client.Dispose();
        _handler.Dispose();
    }
}
