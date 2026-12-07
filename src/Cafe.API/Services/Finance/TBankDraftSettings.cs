using System.Security.Cryptography;
using System.Text.Json;
using Cafe.API.Data;
using Cafe.API.Models;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace Cafe.API.Services.Finance;

public sealed class TBankDraftSettings(
    ApplicationDbContext db, IDataProtectionProvider protection, IOptionsSnapshot<TBankDraftOptions> fallback)
{
    private const string Key = "tbank_draft_settings";
    private readonly IDataProtector _protector = protection.CreateProtector("Cafe.TBank.DraftToken.v1");
    private sealed record Stored(bool Enabled, string AccountNumber, string? ProtectedToken);

    public async Task<TBankDraftOptions> GetAsync(CancellationToken ct)
    {
        var value = await db.AppSettings.AsNoTracking().Where(s => s.Key == Key)
            .Select(s => s.Value).SingleOrDefaultAsync(ct);
        return Decode(value);
    }

    public async Task<TBankDraftOptions> SaveAsync(bool enabled, string account, string? token, int? userId, CancellationToken ct)
    {
        var row = await db.AppSettings.SingleOrDefaultAsync(s => s.Key == Key, ct);
        var current = Decode(row?.Value);
        var next = new TBankDraftOptions
        {
            Enabled = enabled,
            AccountNumber = account,
            Token = string.IsNullOrWhiteSpace(token) ? current.Token : token
        };
        if (enabled && !next.Configured)
            throw new ArgumentException("Для включения укажите токен и расчётный счёт.");

        if (row is null)
        {
            row = new AppSetting { Key = Key };
            db.AppSettings.Add(row);
        }
        row.Value = JsonSerializer.Serialize(new Stored(enabled, account,
            string.IsNullOrEmpty(next.Token) ? null : _protector.Protect(next.Token)));
        row.UpdatedAt = DateTime.UtcNow;
        row.UpdatedByUserId = userId;
        await db.SaveChangesAsync(ct);
        return next;
    }

    private TBankDraftOptions Decode(string? value)
    {
        if (value is null)
        {
            var initial = fallback.Value;
            return new TBankDraftOptions { Enabled = initial.Configured, AccountNumber = initial.AccountNumber, Token = initial.Token };
        }
        var stored = JsonSerializer.Deserialize<Stored>(value)
            ?? throw new InvalidOperationException("Пустые настройки Т-Бизнеса");
        string token = "";
        if (stored.ProtectedToken is not null)
        {
            try { token = _protector.Unprotect(stored.ProtectedToken); }
            catch (CryptographicException) { /* Пользователь может заменить токен в настройках. */ }
        }
        return new TBankDraftOptions { Enabled = stored.Enabled, AccountNumber = stored.AccountNumber, Token = token };
    }
}
