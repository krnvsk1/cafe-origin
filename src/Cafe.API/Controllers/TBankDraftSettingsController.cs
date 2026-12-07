using System.ComponentModel.DataAnnotations;
using Cafe.API.Authorization;
using Cafe.API.Extensions;
using Cafe.API.Services.Finance;
using Microsoft.AspNetCore.Mvc;

namespace Cafe.API.Controllers;

[ApiController]
[HasPermission(Permissions.Settings)]
[Route("api/settings/tbank-drafts")]
public sealed class TBankDraftSettingsController(TBankDraftSettings settings) : ControllerBase
{
    public sealed record UpdateRequest(bool Enabled, [StringLength(22)] string? AccountNumber,
        [StringLength(4096)] string? Token);

    [HttpGet]
    public async Task<IActionResult> Get(CancellationToken ct) => Ok(ToDto(await settings.GetAsync(ct)));

    [HttpPut]
    public async Task<IActionResult> Save(UpdateRequest request, CancellationToken ct)
    {
        var account = request.AccountNumber?.Trim() ?? "";
        var token = request.Token?.Trim();
        if (account.Length != 0 && !TBankDraftOptions.ValidAccount(account))
            return BadRequest(new { message = "Расчётный счёт должен содержать 20 или 22 цифры" });
        if (token?.Any(char.IsWhiteSpace) == true || token?.Any(char.IsControl) == true)
            return BadRequest(new { message = "Укажите токен без пробелов и переносов строк" });
        try
        {
            return Ok(ToDto(await settings.SaveAsync(request.Enabled, account, token, User.GetUserId(), ct)));
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
    }

    private static object ToDto(TBankDraftOptions options) => new
    {
        options.Enabled,
        options.AccountNumber,
        hasToken = !string.IsNullOrWhiteSpace(options.Token),
        options.Configured
    };
}
