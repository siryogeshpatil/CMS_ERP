import { type DynamicModule, Logger, Module, type OnModuleInit } from '@nestjs/common';
import { loadIndicFonts } from './rpt/pdf-text';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { AuditController } from './audit/audit.controller';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { DevMailer, Mailer, TransportMailer } from './auth/mailer';
import { AccountMail } from './ntf/account-mail.service';
import {
  CurriculumSubjectsController, ProgrammeCategoriesController, ProgrammePeriodsController, ProgrammesController,
  ProgrammeVersionsController, RegulationsController, RegulationVersionsController, SubjectsController,
} from './acad/acad.controller';
import { AcadService } from './acad/acad.service';
import {
  AcademicTermsController, AcademicYearsController, CalendarEventsController, OutcomesController, SyllabusController,
} from './acad/curriculum.controller';
import { CurriculumService } from './acad/curriculum.service';
import {
  BatchesController, CategoriesController, EnrolmentsController, StudentsController,
} from './stu/students.controller';
import { StudentsService } from './stu/students.service';
import { AdmissionCyclesController, ApplicationsController, PublicAdmissionsController } from './adm/admissions.controller';
import { AdmissionsService } from './adm/admissions.service';
import { ApplicationDocumentsController, PublicApplicationDocumentsController } from './adm/documents.controller';
import { AdmissionDocumentsService } from './adm/documents.service';
import { ElectiveWindowsController, MyElectivesController, PrerequisitesController, SubjectRegistrationsController } from './stu/electives.controller';
import { ElectivesService } from './stu/electives.service';
import { EnrolmentTransfersController, MyCreditsController, TransfersController } from './stu/transfers.controller';
import { TransfersService } from './stu/transfers.service';
import { DocumentTypesController, MyDocumentsController, StudentDocumentController, StudentDocumentsController } from './stu/documents.controller';
import { StudentDocumentsService } from './stu/documents.service';
import { CertificateController, CertificateTemplatesController, MyCertificatesController, StudentCertificatesController } from './stu/certificates.controller';
import { StudentCertificatesService } from './stu/certificates.service';
import { IdentityCardsController } from './stu/identity-cards.controller';
import { IdentityCardsService } from './stu/identity-cards.service';
import { VerifyController, VerifyService } from './stu/verify.controller';
import { LecturesController, RoomsController, TimetableController } from './tt/timetable.controller';
import { TimetableService } from './tt/timetable.service';
import { PlansController } from './tt/plans.controller';
import { FeeClaimsController } from './fin/claims.controller';
import { ClaimsService } from './fin/claims.service';
import { PlansService } from './tt/plans.service';
import { AttendanceController, StatusCodesController } from './att/attendance.controller';
import { AttendanceService } from './att/attendance.service';
import { ExamsController, ExamTypesController } from './exm/exams.controller';
import { ExamsService } from './exm/exams.service';
import { PortalAccessController, PortalController } from './portal/portal.controller';
import { PortalService } from './portal/portal.service';
import { AssignmentsController, MyAssignmentsController } from './asg/assignments.controller';
import { AssignmentsService } from './asg/assignments.service';
import { FileStore } from './files/file-store';
import { ImportsController } from './imp/import.controller';
import { ImportService } from './imp/import.service';
import { MyPrivacyController, MyStaffPrivacyController, ApplicantPrivacyController, PrivacyBreachesController, PrivacyRequestsController, PrivacySettingsController } from './prv/privacy.controller';
import { PrivacyService } from './prv/privacy.service';
import { RetentionController } from './prv/retention.controller';
import { RetentionService } from './prv/retention.service';
import { QuestionsController } from './qbk/questions.controller';
import { QuestionsService } from './qbk/questions.service';
import { FeedbackController, MyFeedbackController } from './fbk/feedback.controller';
import { AnnouncementsController, MyNotificationsController } from './ntf/notifications.controller';
import { NotificationsService } from './ntf/notifications.service';
import {
  MyNotificationPreferencesController,
  NotificationDeliveriesController,
  NotificationKindsController,
  NotificationTemplatesController,
  WaitingRemindersController,
} from './ntf/delivery.controller';
import { DeliveryService } from './ntf/delivery.service';
import { WaitingRemindersService } from './ntf/reminders.service';
import { Transport } from './ntf/transport';
import { Gateway } from './fin/gateway/gateway';
import { GatewayController, MyOnlinePaymentsController, OnlinePaymentsController, StaffOnlinePaymentsController } from './fin/online-payments.controller';
import { OnlinePaymentsService } from './fin/online-payments.service';
import { ExamSessionsController, HallTicketsController, MyExamsController } from './exm/schedule.controller';
import { ScheduleService } from './exm/schedule.service';
import { MyRevaluationsController, RevaluationsController } from './exm/revaluation.controller';
import { RevaluationService } from './exm/revaluation.service';
import { MyReexamsController, ReexamAttemptsController, ReexamRoundsController } from './exm/reexam.controller';
import { ReexamService } from './exm/reexam.service';
import { DelegationsController, RequestsController, RequestTypesController, WorkflowsController } from './wfl/workflow.controller';
import { WorkflowService } from './wfl/workflow.service';
import { FeedbackService } from './fbk/feedback.service';
import { GrievanceCategoriesController, GrievancesController, MyGrievancesController, MyStaffGrievancesController, ApplicantGrievancesController } from './grv/grievances.controller';
import { GrievancesService } from './grv/grievances.service';
import {
  FeeConcessionsController, FeeHeadsController, FeeInvoicesController, FeeLateFeesController, FeePaymentsController, FeeRefundsController, FeeSchemesController, FeeSettingsController,
  FeesReportController, FeeStructuresController, MyFeesController,
} from './fin/fees.controller';
import { FeesService } from './fin/fees.service';
import {
  LibraryController, LibraryCopiesController, LibraryFinesController, LibraryLoansController, LibraryPoliciesController,
  LibraryReservationsController, LibraryTitlesController, MyLibraryController, StaffLibraryController,
} from './library/library.controller';
import { LibraryLabelsService } from './library/labels.service';
import { LibraryService } from './library/library.service';
import { LibrarySerialsController } from './library/serials.controller';
import { SerialsService } from './library/serials.service';
import { LibraryIllController } from './library/ill.controller';
import { IllService } from './library/ill.service';
import { LibraryOrdersController } from './library/orders.controller';
import { OrdersService } from './library/orders.service';
import {
  MyPlacementsController, PlacementApplicationsController, PlacementDrivesController, PlacementEmployersController, PlacementInternshipsController,
  PlacementOffersController, PlacementsController, PlacementSlotsController,
} from './placements/placements.controller';
import { PlacementsService } from './placements/placements.service';
import { MyPlacementSessionsController, PlacementSessionsController } from './placements/sessions.controller';
import { PlacementSessionsService } from './placements/sessions.service';
import {
  AppraisalCyclesController, AppraisalsController, HrController, LeaveAdjustmentsController, LeaveYearEndController, LeaveRequestsController, LeaveTypesController, MyHrController, MyStaffAttendanceController, StaffAttendanceController,
  StaffCardsController, StaffController, StaffRecordsController,
} from './hr/hr.controller';
import { StaffCardsService } from './hr/staff-cards.service';
import { StaffAttendanceService } from './hr/attendance.service';
import { PayrollFilingsService } from './pay/filings.service';
import { MyPayslipsController, MyTaxController, PayrollController, PayrollFilingsController, PayrollTaxController } from './pay/payroll.controller';
import { PayrollTaxService } from './pay/tax.service';
import { PayrollService } from './pay/payroll.service';
import { HrService } from './hr/hr.service';
import { MyServiceBookController, ServiceBookController, ServiceEntriesController } from './hr/service-book.controller';
import { ServiceBookService } from './hr/service-book.service';
import { AlumniNewslettersController, PublicNewslettersController } from './alumni/newsletters.controller';
import { NewslettersService } from './alumni/newsletters.service';
import { AlumniChaptersController, AlumniMentorshipsController, AlumniReceiptSettingsController, AlumniContributionsController, AlumniController, AlumniEventsController, MyAlumniController, MyMentoringController } from './alumni/alumni.controller';
import { AlumniService } from './alumni/alumni.service';
import { AttainmentController } from './obe/attainment.controller';
import { AccreditationController } from './qa/accreditation.controller';
import { IqacController } from './qa/iqac.controller';
import { AuditsController } from './qa/audits.controller';
import { VisitsController } from './qa/visits.controller';
import { EarlyWarningController, MyFlagsController } from './ews/early-warning.controller';
import { DashboardController } from './dsh/dashboard.controller';
import { GradeCardsController } from './exm/grade-cards.controller';
import { GradeCardsService } from './exm/grade-cards.service';
import { ReportsController } from './rpt/reports.controller';
import { ReportsService } from './rpt/reports.service';
import { SavedReportsController } from './rpt/saved-reports.controller';
import { SavedReportsService } from './rpt/saved-reports.service';
import { DashboardService } from './dsh/dashboard.service';
import { EarlyWarningService } from './ews/early-warning.service';
import { AccreditationService } from './qa/accreditation.service';
import { IqacService } from './qa/iqac.service';
import { AuditsService } from './qa/audits.service';
import { VisitsService } from './qa/visits.service';
import { AttainmentService } from './obe/attainment.service';
import { MyOnlineExamsController, OnlineExamsController } from './onl/online-exams.controller';
import { OnlineExamsService } from './onl/online-exams.service';
import { RateLimiter } from './auth/rate-limit';
import { SessionGuard } from './auth/session.guard';
import { APP_CONFIG, type AppConfig } from './common/config';
import { DbService } from './common/db.service';
import { ProblemFilter } from './common/problem.filter';
import { HealthController } from './health.controller';
import { IamController } from './iam/iam.controller';
import { IamService } from './iam/iam.service';
import {
  AffiliationsController,
  AuthoritiesController,
  CampusesController,
  DepartmentsController,
  GroupsController,
  InstitutionsController,
} from './org/org.controller';
import { OrgService } from './org/org.service';

@Module({})
export class AppModule implements OnModuleInit {
  /** Loads the Indian-script fonts for PDFs up front, so every PDF can print them; without them such text shows as "?". */
  async onModuleInit() {
    await loadIndicFonts().catch((e: unknown) => new Logger('Pdf').warn(`Indian-script fonts not loaded: ${(e as Error).message}`));
  }

  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      controllers: [
        HealthController,
        AuthController,
        GroupsController,
        InstitutionsController,
        CampusesController,
        DepartmentsController,
        AuthoritiesController,
        AffiliationsController,
        IamController,
        AuditController,
        ProgrammeCategoriesController,
        RegulationsController,
        RegulationVersionsController,
        ProgrammesController,
        ProgrammeVersionsController,
        ProgrammePeriodsController,
        CurriculumSubjectsController,
        SubjectsController,
        SyllabusController,
        OutcomesController,
        AcademicYearsController,
        AcademicTermsController,
        CalendarEventsController,
        CategoriesController,
        BatchesController,
        StudentsController,
        EnrolmentsController,
        AdmissionCyclesController,
        ApplicationsController,
        PublicAdmissionsController,
        ApplicationDocumentsController,
        PublicApplicationDocumentsController,
        PrerequisitesController,
        ElectiveWindowsController,
        SubjectRegistrationsController,
        MyElectivesController,
        EnrolmentTransfersController,
        TransfersController,
        DocumentTypesController,
        StudentDocumentsController,
        StudentDocumentController,
        MyDocumentsController,
        CertificateTemplatesController,
        StudentCertificatesController,
        CertificateController,
        MyCertificatesController,
        IdentityCardsController,
        VerifyController,
        MyCreditsController,
        RoomsController,
        TimetableController,
        LecturesController,
        PlansController,
        StatusCodesController,
        AttendanceController,
        ExamTypesController,
        ExamsController,
        PortalAccessController,
        PortalController,
        AssignmentsController,
        MyAssignmentsController,
        QuestionsController,
        OnlineExamsController,
        MyOnlineExamsController,
        FeedbackController,
        MyFeedbackController,
        MyNotificationsController,
        GrievanceCategoriesController,
        GrievancesController,
        MyGrievancesController, MyStaffGrievancesController, ApplicantGrievancesController,
        FeeHeadsController,
        FeeSchemesController,
        FeeSettingsController,
        FeeStructuresController,
        FeeInvoicesController,
        FeePaymentsController,
        FeeLateFeesController,
        FeeConcessionsController,
        FeeClaimsController,
        FeeRefundsController,
        FeesReportController,
        MyFeesController,
        LibraryController,
        LibraryPoliciesController,
        LibraryTitlesController,
        LibrarySerialsController,
        LibraryIllController,
        LibraryOrdersController,
        LibraryCopiesController,
        LibraryLoansController,
        LibraryReservationsController,
        LibraryFinesController,
        MyLibraryController,
        StaffLibraryController,
        PlacementsController,
        PlacementEmployersController,
        PlacementDrivesController,
        PlacementApplicationsController,
        PlacementSlotsController,
        PlacementOffersController,
        PlacementInternshipsController,
        MyPlacementsController,
        PlacementSessionsController,
        MyPlacementSessionsController,
        HrController,
        // Before StaffController, whose POST staff/:id/:kind would take staff/:id/photo.
        StaffCardsController,
        ServiceBookController,
        ServiceEntriesController,
        MyServiceBookController,
        StaffController,
        StaffRecordsController,
        LeaveTypesController,
        LeaveAdjustmentsController,
        LeaveYearEndController,
        LeaveRequestsController,
        AppraisalCyclesController,
        AppraisalsController,
        MyHrController,
        StaffAttendanceController,
        MyStaffAttendanceController,
        PayrollController,
        PayrollFilingsController,
        PayrollTaxController,
        MyTaxController,
        MyPayslipsController,
        AlumniController,
        AlumniEventsController,
        AlumniContributionsController,
        AlumniChaptersController,
        AlumniReceiptSettingsController,
        AlumniMentorshipsController,
        MyMentoringController,
        AlumniNewslettersController,
        PublicNewslettersController,
        MyAlumniController,
        AttainmentController,
        AccreditationController,
        IqacController,
        AuditsController,
        VisitsController,
        EarlyWarningController,
        MyFlagsController,
        DashboardController,
        ReportsController,
        GradeCardsController,
        SavedReportsController,
        NotificationKindsController,
        NotificationTemplatesController,
        WaitingRemindersController,
        MyNotificationPreferencesController,
        NotificationDeliveriesController,
        WorkflowsController,
        RequestTypesController,
        RequestsController,
        DelegationsController,
        ExamSessionsController,
        RevaluationsController,
        MyRevaluationsController,
        ReexamRoundsController,
        ReexamAttemptsController,
        MyReexamsController,
        MyOnlinePaymentsController,
        StaffOnlinePaymentsController,
        GatewayController,
        OnlinePaymentsController,
        HallTicketsController,
        MyExamsController,
        AnnouncementsController,
        ImportsController,
        PrivacySettingsController,
        PrivacyRequestsController,
        PrivacyBreachesController,
        MyPrivacyController,
        MyStaffPrivacyController, ApplicantPrivacyController,
        RetentionController,
      ],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        Transport,
        {
          provide: Mailer,
          useFactory: (t: Transport) => (config.EMAIL_TRANSPORT === 'smtp' ? new TransportMailer(config, t) : new DevMailer(config)),
          inject: [Transport],
        },
        { provide: APP_GUARD, useClass: SessionGuard },
        { provide: APP_FILTER, useClass: ProblemFilter },
        DbService,
        AccountMail,
        RateLimiter,
        AuthService,
        OrgService,
        IamService,
        AcadService,
        CurriculumService,
        StudentsService,
        AdmissionsService,
        AdmissionDocumentsService,
        ElectivesService,
        TransfersService,
        StudentDocumentsService,
        StudentCertificatesService,
        IdentityCardsService,
        VerifyService,
        TimetableService,
        PlansService,
        ClaimsService,
        AttendanceService,
        ExamsService,
        PortalService,
        AssignmentsService,
        FileStore,
        QuestionsService,
        OnlineExamsService,
        FeedbackService,
        NotificationsService,
        GrievancesService,
        FeesService,
        LibraryService,
        SerialsService,
        IllService,
        OrdersService,
        LibraryLabelsService,
        PlacementsService,
        PlacementSessionsService,
        HrService,
        ServiceBookService,
        StaffCardsService,
        StaffAttendanceService,
        PayrollService,
        PayrollFilingsService,
        PayrollTaxService,
        AlumniService,
        NewslettersService,
        AttainmentService,
        AccreditationService,
        IqacService,
        AuditsService,
        VisitsService,
        EarlyWarningService,
        DashboardService,
        ReportsService,
        GradeCardsService,
        SavedReportsService,
        DeliveryService,
        WaitingRemindersService,
        WorkflowService,
        ScheduleService,
        RevaluationService,
        ReexamService,
        OnlinePaymentsService,
        Gateway,
        ImportService,
        PrivacyService,
        RetentionService,
      ],
    };
  }
}
