using NUnit.Framework;
using UnityEngine;

public class DropNoteOffsetTests
{
    // The same music stored at time_base 960 doubles every tick, so durationTick doubles
    // and the raw speed ratio would halve; the time-base compensation must cancel that
    // exactly. Port of Cylheim ca424f81's equivalent-time-base tests.
    [Test]
    public void ScreenSpaceOffsetIsStableAcrossEquivalentTimeBases()
    {
        var baseOffset = DropNoteOffset.ComputeScreenSpaceOffsetY(500, 480, 0.1, 1);
        var scaledOffset = DropNoteOffset.ComputeScreenSpaceOffsetY(1000, 960, 0.1, 1);

        Assert.That(baseOffset, Is.EqualTo(1600d / 1080d).Within(1e-9),
            "pinned amplitude of the ported constant: 8_000_000/500 * 0.1 = 1600 screen pixels at 1080p");
        Assert.That(scaledOffset, Is.EqualTo(baseOffset).Within(1e-6),
            "equivalent charts must fall at the same speed");
        Assert.That(DropNoteOffset.ComputeScreenSpaceOffsetY(500, 480, 0.1, -1),
            Is.EqualTo(-baseOffset).Within(1e-6), "direction only flips the sign");
    }

    [TestCase(1, -14.814815f)] // Up rises from below: negative Y in Unity world space
    [TestCase(0, 14.814815f)] // Down falls from above: positive Y
    public void LocalOffsetKeepsEquivalentTimeBaseChartsAtEqualSpeed(int noteDirection, float expectedY)
    {
        using (var fixture = new DropDragGuardTests.InputFixture(GameMode.Practice))
        {
            var baseNote = fixture.Click(1, 2f);
            var scaledNote = fixture.Click(2, 2f);
            // durationTick=500 at time_base 480 vs durationTick=1000 at time_base 960:
            // same music, different tick scale.
            ApplyTimeBase(baseNote, 480, 100);
            ApplyTimeBase(scaledNote, 960, 200);
            baseNote.Model.NoteDirection = noteDirection;
            scaledNote.Model.NoteDirection = noteDirection;

            fixture.Time(1.9f); // both notes are 0.1s from landing

            var baseOffset = DropNoteOffset.ComputeLocalOffset(baseNote);
            var scaledOffset = DropNoteOffset.ComputeLocalOffset(scaledNote);

            // The fixture camera is orthographic with size 5 -> 10 world units per screen
            // height: 1600/1080 screen pixels * 10 = 14.814815 world units.
            Assert.That(baseOffset.y, Is.EqualTo(expectedY).Within(0.0001f));
            Assert.That(scaledOffset.y, Is.EqualTo(baseOffset.y).Within(0.0001f),
                "equivalent charts at another time base fall at the same speed");
        }
    }

    // Exit ride: past start_time an unjudged drop keeps its approach speed and fades on the
    // exit clock, capped 0.2 screen heights past the judgment line. The fixture camera is
    // orthographic with size 5, so one screen height is 10 world units and the cap is 2 world
    // units; the fixture notes are unscaled, so local and world offsets coincide.
    [TestCase(0)] // Down: keeps falling below the line (negative Y)
    [TestCase(1)] // Up: keeps rising above the line (positive Y)
    public void SlowPageRidesTheFullFadeAndClampsAtTheTravelCap(int noteDirection)
    {
        using (var fixture = new DropDragGuardTests.InputFixture(GameMode.Practice))
        {
            var note = fixture.Click(1, 2f);
            // durationTick = (1600 - 0) * 5 = 8000 at time_base 480: 1000/1080 screen heights
            // per second, so the 0.2 cap takes 0.216s and the 0.15s fade never reaches it.
            ApplyTimeBase(note, 480, 1600);
            note.Model.NoteDirection = noteDirection;

            Assert.That(DropNoteOffset.ExitTravelSeconds(note), Is.EqualTo(0.216).Within(1e-9));
            Assert.That(DropNoteOffset.ExitRideSeconds(note),
                Is.EqualTo(DropNoteOffset.ExitDropDuration).Within(1e-12),
                "the fade duration binds before the travel cap on a slow page");
            Assert.That(DropNoteOffset.ExitClockScale(note), Is.EqualTo(1d).Within(1e-12));

            // Past the line the offset continues the same approach line: half the travel
            // distance (0.108s) is exactly one world unit in the approaching direction.
            float sign = noteDirection == 1 ? 1f : -1f;
            var halfTravel = DropNoteOffset.ComputeRideLocalOffset(note, -0.108);
            var cap = DropNoteOffset.ComputeRideLocalOffset(note, -0.216);
            var beyondCap = DropNoteOffset.ComputeRideLocalOffset(note, -0.5);

            Assert.That(halfTravel.y, Is.EqualTo(sign * 1f).Within(1e-4f),
                "the ride continues the approach direction past the line");
            Assert.That(cap.y, Is.EqualTo(sign * 2f).Within(1e-4f),
                "the 0.2 screen height cap is 2 world units at this camera height");
            Assert.That(beyondCap.y, Is.EqualTo(cap.y).Within(1e-6f),
                "the ride clamps exactly at the travel cap instead of running away");

            fixture.Time(2.108f);
            Assert.That(DropNoteOffset.ComputeRideLocalOffset(note).y,
                Is.EqualTo(sign * 1f).Within(1e-3f), "the Game.Time driven ride matches");
            Assert.That(DropNoteOffset.ComputeExitAlpha(note), Is.EqualTo(1f - 0.108f / 0.15f).Within(1e-4f),
                "the fade runs linearly over the ride");
            fixture.Time(2.15f);
            Assert.That(DropNoteOffset.ComputeExitAlpha(note), Is.EqualTo(0f),
                "the capsule is gone once the fade completes; the miss window is still open");
        }
    }

    [Test]
    public void FastPageCompressesTheExitClockOntoTheTravelCap()
    {
        using (var fixture = new DropDragGuardTests.InputFixture(GameMode.Practice))
        {
            var note = fixture.Click(1, 2f);
            // durationTick = 500 at time_base 480: the drop speed anchor of this renderer.
            ApplyTimeBase(note, 480, 100);
            note.Model.NoteDirection = 0;

            var travel = DropNoteOffset.ExitTravelSeconds(note);
            var ride = DropNoteOffset.ExitRideSeconds(note);
            Assert.That(travel, Is.EqualTo(0.0135).Within(1e-9),
                "0.2 screen heights at 8_000_000/500 * 0.1s per 1600px");
            Assert.That(ride, Is.EqualTo(travel).Within(1e-12),
                "a fast fall is capped by the travel distance, not by the fade duration");
            Assert.That(DropNoteOffset.ExitClockScale(note), Is.EqualTo(0.15 / 0.0135).Within(1e-9),
                "the exit clock compresses so the fade still takes exactly 0.15s of exit time");
            Assert.That(DropNoteOffset.ComputeExitAlpha(ride, ride), Is.EqualTo(0f),
                "the fade completes exactly at the travel cap");
            Assert.That(DropNoteOffset.ComputeExitAlpha(ride / 2, ride), Is.EqualTo(0.5f).Within(1e-6f));

            fixture.Time(2.02f);
            Assert.That(DropNoteOffset.ComputeRideLocalOffset(note).y, Is.EqualTo(-2f).Within(1e-4f),
                "the ride stops at the 0.2 screen height cap");
            Assert.That(DropNoteOffset.ComputeExitAlpha(note), Is.EqualTo(0f));
        }
    }

    [Test]
    public void DegeneratePageFreezesAtTheLineAndKeepsAlphaFinite()
    {
        using (var fixture = new DropDragGuardTests.InputFixture(GameMode.Practice))
        {
            var note = fixture.Click(1, 2f);
            ApplyTimeBase(note, 480, 0); // durationTick = 0

            Assert.That(DropNoteOffset.ExitTravelSeconds(note), Is.EqualTo(0d));
            Assert.That(DropNoteOffset.ExitRideSeconds(note),
                Is.EqualTo(DropNoteOffset.ExitDropDuration).Within(1e-12));
            Assert.That(DropNoteOffset.ExitClockScale(note), Is.EqualTo(1d));
            Assert.That(DropNoteOffset.ComputeRideLocalOffset(note), Is.EqualTo(Vector3.zero));

            fixture.Time(2.5f);
            Assert.That(DropNoteOffset.ComputeRideLocalOffset(note), Is.EqualTo(Vector3.zero),
                "a degenerate speed never leaves the line");
            Assert.That(DropNoteOffset.ComputeExitAlpha(note), Is.Not.NaN);
        }
    }

    [Test]
    public void ExitAlphaNeverProducesNaN()
    {
        Assert.That(DropNoteOffset.ComputeExitAlpha(double.NaN, 0.15), Is.EqualTo(0f));
        Assert.That(DropNoteOffset.ComputeExitAlpha(0.05, double.NaN), Is.EqualTo(0f));
        Assert.That(DropNoteOffset.ComputeExitAlpha(0.05, double.PositiveInfinity), Is.EqualTo(0f));
        Assert.That(DropNoteOffset.ComputeExitAlpha(0.05, 0), Is.EqualTo(0f));
        Assert.That(DropNoteOffset.ComputeExitAlpha(double.PositiveInfinity, 0.15), Is.EqualTo(0f));
        Assert.That(DropNoteOffset.ComputeExitAlpha(-1, double.NaN), Is.EqualTo(1f),
            "before the line the note stays fully opaque even with an unusable ride length");
        Assert.That(DropNoteOffset.ComputeExitAlpha(0, 0.15), Is.EqualTo(1f));
    }

    [Test]
    public void NonFiniteClockAndSingularScaleProduceNoOffset()
    {
        using (var fixture = new DropDragGuardTests.InputFixture(GameMode.Practice))
        {
            var note = fixture.Click(1, 2f);
            ApplyTimeBase(note, 480, 1600);

            DropDragGuardTests.SetProperty(note.Game, nameof(Game.Time), float.NaN);
            Assert.That(DropNoteOffset.ComputeRideLocalOffset(note), Is.EqualTo(Vector3.zero));
            Assert.That(DropNoteOffset.ComputeExitAlpha(note), Is.EqualTo(0f), "never NaN");

            DropDragGuardTests.SetProperty(note.Game, nameof(Game.Time), 2.05f);
            note.transform.localScale = Vector3.zero;
            Assert.That(DropNoteOffset.ComputeRideLocalOffset(note), Is.EqualTo(Vector3.zero),
                "a singular note scale skips the offset instead of returning NaN");
        }
    }

    [Test]
    public void RideBeforeTheLineMatchesTheClassicOffsetAndARewindRestoresIt()
    {
        using (var fixture = new DropDragGuardTests.InputFixture(GameMode.Practice))
        {
            var note = fixture.Click(1, 2f);
            ApplyTimeBase(note, 480, 1600);
            note.Model.NoteDirection = 0;

            fixture.Time(1.9f);
            var classic = DropNoteOffset.ComputeLocalOffset(note);
            Assert.That(classic.y, Is.GreaterThan(0f), "before the line the capsule is above the line");
            Assert.That(DropNoteOffset.ComputeRideLocalOffset(note), Is.EqualTo(classic),
                "the ride is the classic offset until the line");
            Assert.That(DropNoteOffset.ComputeRideLocalOffset(note, 0.1).y,
                Is.EqualTo(classic.y).Within(1e-4f),
                "an explicit pre-line time difference gives the classic offset too");
            Assert.That(DropNoteOffset.ComputeExitAlpha(note), Is.EqualTo(1f));

            fixture.Time(2.05f); // past the line, mid-fade
            Assert.That(DropNoteOffset.ComputeRideLocalOffset(note).y, Is.LessThan(0f),
                "the ride continues below the line");
            Assert.That(DropNoteOffset.ComputeExitAlpha(note), Is.EqualTo(1f - 0.05f / 0.15f).Within(1e-4f));

            fixture.Time(1.9f); // seek backwards
            Assert.That(DropNoteOffset.ComputeExitAlpha(note), Is.EqualTo(1f));
            Assert.That(DropNoteOffset.ComputeRideLocalOffset(note), Is.EqualTo(classic),
                "pose and fade are pure functions of Game.Time, so a seek restores both");
        }
    }

    private static void ApplyTimeBase(Note note, double timeBase, int pageEndTick)
    {
        DropDragGuardTests.SetProperty(note, nameof(Note.Chart), new ChartModel {time_base = timeBase});
        DropDragGuardTests.SetProperty(note, nameof(Note.Page), new ChartModel.Page
        {
            start_tick = 0, end_tick = pageEndTick
        });
    }
}
