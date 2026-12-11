import { NextResponse } from "next/server";
import { randomInt } from "node:crypto";
import { RtcRole, RtcTokenBuilder } from "agora-token";
import { getAuthFromRequest } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

const TOKEN_EXPIRY_SECONDS = 60 * 60;
const AGORA_HEX_32_PATTERN = /^[0-9a-fA-F]{32}$/;

export async function POST(request: Request) {
  try {
    const authUser = getAuthFromRequest(request);

    if (!authUser || !["Doctor", "Patient"].includes(authUser.role)) {
      return NextResponse.json(
        { error: "Authentication required." },
        { status: 401 }
      );
    }

    const body = await request.json().catch(() => null);
    const appointmentId = body?.appointmentId;

    if (
      typeof appointmentId !== "string" ||
      appointmentId.length < 1 ||
      appointmentId.length > 100
    ) {
      return NextResponse.json(
        { error: "Valid appointmentId is required." },
        { status: 400 }
      );
    }

    const appointment = await prisma.appointment.findUnique({
      where: { id: appointmentId },
      include: {
        doctor: true,
        patient: true,
      },
    });

    if (!appointment) {
      return NextResponse.json(
        { error: "Appointment not found." },
        { status: 404 }
      );
    }

    if (appointment.status !== "CONFIRMED") {
      return NextResponse.json(
        { error: "Only confirmed appointments can join a video call." },
        { status: 403 }
      );
    }

    if (
      !["Video Consultation", "Online Consultation"].includes(
        appointment.appointmentType
      )
    ) {
      return NextResponse.json(
        { error: "This appointment is not a video consultation." },
        { status: 403 }
      );
    }

    const isDoctor =
      authUser.role === "Doctor" &&
      appointment.doctor?.userId === authUser.id;

    const isPatient =
      authUser.role === "Patient" &&
      appointment.patient?.userId === authUser.id;

    if (!isDoctor && !isPatient) {
      return NextResponse.json(
        { error: "You are not authorized for this appointment." },
        { status: 403 }
      );
    }

    const appId = process.env.NEXT_PUBLIC_AGORA_APP_ID?.trim();
    const appCertificate = process.env.AGORA_APP_CERTIFICATE?.trim();

    if (!appId || !appCertificate) {
      console.error("Agora environment variables are missing.");
      return NextResponse.json(
        { error: "Video service is not configured." },
        { status: 500 }
      );
    }

    if (
      !AGORA_HEX_32_PATTERN.test(appId) ||
      !AGORA_HEX_32_PATTERN.test(appCertificate)
    ) {
      console.error(
        "Agora environment variables do not match the required 32-character hexadecimal format."
      );
      return NextResponse.json(
        {
          error:
            "Video service is not properly configured. A valid 32-character Agora App ID and App Certificate are required.",
        },
        { status: 500 }
      );
    }

    const channelName = `dfh_${appointment.id.replace(/-/g, "")}`;
    const uid = randomInt(1, 0xFFFFFFFF);

    const token = RtcTokenBuilder.buildTokenWithUid(
      appId,
      appCertificate,
      channelName,
      uid,
      RtcRole.PUBLISHER,
      TOKEN_EXPIRY_SECONDS,
      TOKEN_EXPIRY_SECONDS
    );

    if (!token) {
      console.error("Agora token builder returned an empty token.");
      return NextResponse.json(
        { error: "Unable to generate a valid video call token." },
        { status: 500 }
      );
    }

    return NextResponse.json({
      appId,
      channelName,
      uid,
      token,
      expiresIn: TOKEN_EXPIRY_SECONDS,
    });
  } catch (error) {
    console.error("Agora token error:", error);
    return NextResponse.json(
      { error: "Unable to generate video call token." },
      { status: 500 }
    );
  }
}
