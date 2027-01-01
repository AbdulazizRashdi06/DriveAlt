using System.Net;
using System.Net.Http.Json;
using System.Text.Json.Nodes;
using DriveAlt.Api.Chat;
using DriveAlt.Api.Data;
using Microsoft.EntityFrameworkCore;

namespace DriveAlt.Api.Tests;

public partial class ApiTests
{
    private const string AdminChats = "/api/admin/conversations";

    [Fact]
    public async Task Conversation_review_is_reserved_for_configured_uploaders()
    {
        var owner = await app.SignInAsync(ApiFactory.Uploader);
        var student = await app.SignInAsync("99-0011");
        var chat = await NewChatAsync(student);
        var guest = NewVisitor();
        await ContinueAsGuestAsync(guest);
        var promoted = await app.SignInAsync("99-0012");
        var id = (await promoted.GetFromJsonAsync<JsonObject>("/api/auth/me"))!["id"]!.GetValue<Guid>();
        (await owner.PutAsJsonAsync($"/api/admin/users/{id}/role", new { role = Roles.Uploader })).EnsureSuccessStatusCode();
        Assert.Equal(HttpStatusCode.OK, (await promoted.GetAsync("/api/admin/stats")).StatusCode);

        Assert.True((await owner.GetFromJsonAsync<JsonObject>("/api/auth/me"))!["canReviewChats"]!.GetValue<bool>());
        foreach (var client in new[] { student, guest, promoted })
        {
            Assert.False((await client.GetFromJsonAsync<JsonObject>("/api/auth/me"))!["canReviewChats"]!.GetValue<bool>());
            Assert.Equal(HttpStatusCode.Forbidden, (await client.GetAsync(AdminChats)).StatusCode);
            Assert.Equal(HttpStatusCode.Forbidden, (await client.GetAsync($"{AdminChats}/{chat}")).StatusCode);
        }
        using var signedOut = app.NewClient();
        Assert.Equal(HttpStatusCode.Unauthorized, (await signedOut.GetAsync(AdminChats)).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await signedOut.GetAsync($"{AdminChats}/{chat}")).StatusCode);
        // Review access must not change the owner check on the normal chat endpoints.
        Assert.Equal(HttpStatusCode.NotFound, (await owner.GetAsync($"/api/chats/{chat}")).StatusCode);
    }

    [Fact]
    public async Task Conversation_review_filters_individual_messages_by_Muscat_day_and_current_student_role()
    {
        var owner = await app.SignInAsync(ApiFactory.Uploader);
        using var scope = app.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDb>();
        var student = new User { UniId = "99-0001", Email = "hidden@example.test" };
        var guest = new User { UniId = "guest-" + Guid.NewGuid(), Email = "", Role = Roles.Guest };
        db.Users.AddRange(student, guest);
        var ownerId = (await db.Users.SingleAsync(u => u.UniId == ApiFactory.Uploader)).Id;
        const string date = "2024-06-12";
        var start = new DateTime(2024, 6, 11, 20, 0, 0, DateTimeKind.Utc);
        var end = start.AddDays(1);
        var chat = new Conversation
        {
            UserId = student.Id, Title = "Earlier chat title", CreatedAt = start.AddDays(-1), UpdatedAt = end,
            Messages =
            [
                new() { Role = "user", Text = "Yesterday", CreatedAt = start.AddMilliseconds(-1) },
                new() { Role = "user", Text = "First message", CreatedAt = start },
                new() { Role = "bot", Text = "Declined", CreatedAt = end.AddMilliseconds(-1), Refused = true },
                new() { Role = "user", Text = "Tomorrow", CreatedAt = end },
            ],
        };
        db.Conversations.Add(chat);
        var excluded = new[] { ownerId, guest.Id, Guid.NewGuid() }.Select(userId => new Conversation
        {
            UserId = userId, Messages = [new() { Role = "user", Text = "Excluded", CreatedAt = start }],
        }).ToArray();
        db.Conversations.AddRange(excluded);
        await db.SaveChangesAsync();

        var list = await owner.GetAsync($"{AdminChats}?date={date}");
        list.EnsureSuccessStatusCode();
        Assert.True(list.Headers.CacheControl?.NoStore);
        Assert.True(list.Headers.CacheControl?.Private);
        var item = Assert.Single((await list.Content.ReadFromJsonAsync<JsonObject>())!["items"]!.AsArray())!.AsObject();
        Assert.Equal(chat.Id, item["id"]!.GetValue<Guid>());
        Assert.Equal(student.UniId, item["uniId"]!.GetValue<string>());
        Assert.Equal(start, item["firstAt"]!.GetValue<DateTime>());
        Assert.Equal(end.AddMilliseconds(-1), item["lastAt"]!.GetValue<DateTime>());
        Assert.Equal(2, item["messageCount"]!.GetValue<int>());
        Assert.Equal(1, item["refusedCount"]!.GetValue<int>());
        Assert.False(item.ContainsKey("email") || item.ContainsKey("title") || item.ContainsKey("messages"));

        foreach (var other in excluded)
            Assert.Equal(HttpStatusCode.NotFound, (await owner.GetAsync($"{AdminChats}/{other.Id}?date={date}")).StatusCode);
        var path = $"{AdminChats}/{chat.Id}";
        Assert.Equal(HttpStatusCode.NotFound, (await owner.GetAsync(path)).StatusCode); // Omitted date defaults to today.
        var day = await owner.GetFromJsonAsync<JsonObject>($"{path}?date={date}");
        Assert.Equal(student.UniId, day!["uniId"]!.GetValue<string>());
        Assert.Equal(["First message", "Declined"], day["messages"]!.AsArray().Select(m => m!["text"]!.GetValue<string>()));
        Assert.DoesNotContain(student.Email, day.ToJsonString());
        Assert.DoesNotContain(chat.Title, day.ToJsonString());
        Assert.Equal(4, (await owner.GetFromJsonAsync<JsonObject>($"{path}?date=all"))!["messages"]!.AsArray().Count);
        Assert.Equal(HttpStatusCode.NotFound, (await owner.GetAsync($"{path}?date=2024-06-14")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await owner.GetAsync($"{AdminChats}?date=2024-02-30")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await owner.GetAsync($"{path}?date=invalid")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await owner.GetAsync($"{path}?date=all&page=0")).StatusCode);

        // A stale link must stop working as soon as the account is no longer a student.
        student.Role = Roles.Uploader;
        await db.SaveChangesAsync();
        Assert.Equal(HttpStatusCode.NotFound, (await owner.GetAsync($"{path}?date=all")).StatusCode);
    }

    [Fact]
    public async Task Conversation_detail_pages_tied_timestamps_and_returns_only_shown_results_and_option_labels()
    {
        var owner = await app.SignInAsync(ApiFactory.Uploader);
        using var scope = app.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDb>();
        var student = new User { UniId = "99-0002", Email = "student@example.test" };
        db.Users.Add(student);
        var ownerId = (await db.Users.SingleAsync(u => u.UniId == ApiFactory.Uploader)).Id;
        var page = new Page { Number = 1, Text = "Internal page text", Width = 600, Height = 800 };
        db.Files.Add(new DocFile
        {
            Title = "Review fixture", OriginalName = "review.pdf", Sha256 = Guid.NewGuid().ToString(),
            Course = await db.Courses.SingleAsync(c => c.Slug == "data-structures"),
            UploadedById = ownerId, Pages = [page], PageCount = 1,
        });
        db.Bookmarks.Add(new Bookmark { Page = page, UserId = student.Id });
        var at = new DateTime(2024, 7, 1, 12, 0, 0, DateTimeKind.Utc);
        var hidden = $"p:{Guid.NewGuid()}";
        var bot = new Message
        {
            Role = "bot", CreatedAt = at.AddMinutes(1), Text = "Pick a course", Results = [$"p:{page.Id}"],
            More = [hidden], MoreCommentary = ["Internal follow-up"],
            Options = ChatOption.Write([new ChatOption
            {
                Label = "Data Structures", Done = true, Refs = [hidden], FoundCommentary = "Internal draft",
                Meaning = "Internal query",
            }]),
        };
        var tied = Enumerable.Range(0, 50).Select(i => new Message { Role = "user", Text = $"Request {i}", CreatedAt = at })
            .OrderByDescending(m => m.Id).ToList();
        var chat = new Conversation { UserId = student.Id, Messages = [bot, .. tied] };
        db.Conversations.Add(chat);
        await db.SaveChangesAsync();

        var path = $"{AdminChats}/{chat.Id}?date=all";
        var first = await owner.GetFromJsonAsync<JsonObject>(path);
        Assert.True(first!["hasMore"]!.GetValue<bool>());
        Assert.Equal(tied.Select(m => m.Id).Order(), first["messages"]!.AsArray().Select(m => m!["id"]!.GetValue<Guid>()));
        var response = await owner.GetAsync($"{path}&page=2");
        response.EnsureSuccessStatusCode();
        Assert.True(response.Headers.CacheControl?.NoStore);
        Assert.True(response.Headers.CacheControl?.Private);
        var second = (await response.Content.ReadFromJsonAsync<JsonObject>())!;
        Assert.Equal(2, second["page"]!.GetValue<int>());
        Assert.False(second["hasMore"]!.GetValue<bool>());
        var message = Assert.Single(second["messages"]!.AsArray())!;
        Assert.Equal(bot.Id, message["id"]!.GetValue<Guid>());
        Assert.Equal(1, message["moreCount"]!.GetValue<int>());
        var result = Assert.Single(message["results"]!.AsArray())!;
        Assert.Equal($"p:{page.Id}", result["ref"]!.GetValue<string>());
        Assert.False(result["saved"]!.GetValue<bool>());
        var option = Assert.Single(message["options"]!.AsArray())!;
        Assert.Equal("Data Structures", option["label"]!.GetValue<string>());
        Assert.Equal(1, option["count"]!.GetValue<int>());
        Assert.DoesNotContain(hidden, second.ToJsonString());
        Assert.DoesNotContain("Internal", second.ToJsonString());
    }
}
