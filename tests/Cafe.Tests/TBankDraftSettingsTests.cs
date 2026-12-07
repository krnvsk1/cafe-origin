using Cafe.API.Data;
using Cafe.API.Services.Finance;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Xunit;

namespace Cafe.Tests;

public sealed class TBankDraftSettingsTests
{
    [Fact]
    public async Task SavedSettings_EncryptToken_AndOverrideEnvironmentWhenDisabled()
    {
        await using var db = new ApplicationDbContext(new DbContextOptionsBuilder<ApplicationDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString()).Options);
        var protection = new EphemeralDataProtectionProvider();
        var fallback = new TestOptions(new TBankDraftOptions
        {
            Token = "environment-test-token", AccountNumber = "40702810000000000000"
        });
        var settings = new TBankDraftSettings(db, protection, fallback);

        Assert.True((await settings.GetAsync(default)).Configured);
        await settings.SaveAsync(true, "40702810000000000001", "new-test-token", 1, default);
        Assert.DoesNotContain("new-test-token", (await db.AppSettings.SingleAsync()).Value);
        Assert.Equal("new-test-token", (await new TBankDraftSettings(db, protection, fallback).GetAsync(default)).Token);

        await settings.SaveAsync(false, "40702810000000000001", null, 1, default);
        var disabled = await settings.GetAsync(default);
        Assert.False(disabled.Configured);
        Assert.Equal("new-test-token", disabled.Token);
    }

    private sealed class TestOptions(TBankDraftOptions value) : IOptionsSnapshot<TBankDraftOptions>
    {
        public TBankDraftOptions Value => value;
        public TBankDraftOptions Get(string? name) => value;
    }
}
